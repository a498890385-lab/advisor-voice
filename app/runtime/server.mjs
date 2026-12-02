import {createServer} from 'node:http';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname,resolve as resolvePath} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import WebSocket,{WebSocketServer} from 'ws';
import {createDelegationBridge} from '@mossai/mosslive';
import {validateRequest,filterEvent} from './public-api.mjs';
const assets=new Set(['js/client-demo.js','js/product-view.js','js/public-session.js','js/speaker.js','js/playback.js','js/mic.js','js/pcm.js','js/capture-worklet.js','js/personas.js','js/advisor.js','js/memory.js','product/index.css','product/voice.css','product/client.css','product/personas.css','product/advisor.css','product/memory.css','product/orb-renderer.js','product/mosi-logo.png','product/index.html']);
// Persona store: one JSON file next to the app, owned by the user.
const PERSONA_FILE=resolvePath(dirname(fileURLToPath(import.meta.url)),'../data/personas.json');
const PERSONA_MAX=200, PROMPT_MAX=16000, NAME_MAX=60, BODY_MAX=2*1024*1024;
function validatePersonas(data){
 if(!data||typeof data!=='object'||!Array.isArray(data.personas))throw Error('personas must be an array');
 if(data.personas.length>PERSONA_MAX)throw Error('too many personas');
 const seen=new Set();
 for(const p of data.personas){
  if(!p||typeof p!=='object')throw Error('persona must be an object');
  if(typeof p.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(p.id))throw Error('invalid persona id');
  if(seen.has(p.id))throw Error('duplicate persona id');
  seen.add(p.id);
  if(typeof p.name!=='string'||!p.name.trim()||Array.from(p.name).length>NAME_MAX)throw Error('invalid persona name');
  if(typeof p.prompt!=='string'||Array.from(p.prompt).length>PROMPT_MAX)throw Error('persona prompt exceeds '+PROMPT_MAX+' characters');
 }
 return {personas:data.personas,active:typeof data.active==='string'&&seen.has(data.active)?data.active:null};
}
const browserActions=new Set(['media.mode','mic_state','video.state','video.stream_focus','playback.chunk.completed','playback.completed','playback.stopped','session.update','conversation.item.create','response.create','ping']);
const loopback=h=>['localhost','127.0.0.1','[::1]'].includes(h);
export function taskTitle(data,apiKey='') {
 if(data?.purpose==='reasoning')return '正在思考';
 if(data?.purpose!=='task'||typeof data.objective!=='string')return '后台任务';
 const clean=data.objective.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim();
 const chars=Array.from(apiKey?clean.split(apiKey).join('[redacted]'):clean);
 return chars.length?chars.slice(0,40).join('')+(chars.length>40?'…':''):'后台任务';
}
export async function startLocalClient({listen='127.0.0.1:17860',url,apiKey,model,user,delegation='client',run,sessionToken,onEvent,onControl,routes,...runnerOptions}){
 const address=new URL(url),bind=new URL(`http://${listen}`);
 if(!loopback(bind.hostname)||!['client','none'].includes(delegation))throw Error('INVALID_LOCAL_CONFIGURATION');
 if((address.protocol!=='wss:'&&!(address.protocol==='ws:'&&loopback(address.hostname)))||address.username||address['pass'+'word']||address.search||address.hash)throw Error('PUBLIC_WSS_URL_REQUIRED');
 if(!apiKey||/[\r\n]/.test(apiKey))throw Error('API_KEY_REQUIRED');
 if(delegation==='client'){const probe=createDelegationBridge({run,...runnerOptions,send:()=>{}});await probe.close();}
 if(model)address.searchParams.set('model',model);if(user)address.searchParams.set('user',user);
 const token=sessionToken??randomBytes(32).toString('hex'),wss=new WebSocketServer({noServer:true,maxPayload:16*1024*1024});
 let active,closing=false,cleanupError,closePromise;
 const server=createServer(async(req,res)=>{
  const reject=(code,body)=>{res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8'});res.end(body??'');};
  if(req.headers.host!==authority)return reject(403);
  const path=new URL(req.url,`http://${authority}`).pathname;
  // Same-origin token endpoint: no CORS headers, so other pages cannot read it.
  // The WebSocket upgrade still enforces Origin, so this does not widen access.
  if(path==='/api/token'){
   res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
   res.end(JSON.stringify({token}));
   return;
  }
  const custom=routes&&Object.hasOwn(routes,path)?routes[path]:null;
  if(custom){
   try{await custom(req,res,{reject});}catch{try{reject(500);}catch{}}
   return;
  }
  if(path==='/api/personas'){
   if(req.method==='GET'){
    let body='{"personas":[],"active":null}';
    try{body=await readFile(PERSONA_FILE,'utf8');}catch{}
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    res.end(body);return;
   }
   if(req.method==='PUT'){
    try{
     const chunks=[];let size=0;
     for await(const chunk of req){size+=chunk.length;if(size>BODY_MAX)throw Error('body too large');chunks.push(chunk);}
     const stored=validatePersonas(JSON.parse(Buffer.concat(chunks).toString('utf8')));
     await mkdir(dirname(PERSONA_FILE),{recursive:true});
     await writeFile(PERSONA_FILE,JSON.stringify(stored,null,2)+'\n',{mode:0o600});
     res.writeHead(204);res.end();
    }catch(error){reject(400,'personas: '+error.message);}
    return;
   }
   return reject(405);
  }
  if(req.method!=='GET')return reject(405);
  const name=path==='/'?'product/index.html':path.slice(1);
  if(!assets.has(name))return reject(404);
  try{const body=await readFile(new URL(`../web/${name}`,import.meta.url));
   const type=name.endsWith('.html')?'text/html; charset=utf-8'
    :name.endsWith('.css')?'text/css; charset=utf-8'
    :name.endsWith('.png')?'image/png'
    :name.endsWith('.js')?'text/javascript; charset=utf-8'
    :'application/octet-stream';
   res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"});
   res.end(body);
  }catch{reject(500);}
 });
 let authority;
 server.on('upgrade',async(req,socket,head)=>{
  const reject=code=>{socket.end(`HTTP/1.1 ${code} Rejected\r\nConnection: close\r\n\r\n`);};
  const path=new URL(req.url,`http://${authority}`),given=Buffer.from(path.searchParams.get('token')??'');
  if(req.headers.host!==authority||req.headers.origin!==`http://${authority}`||path.pathname!=='/connect'||given.length!==token.length||!timingSafeEqual(given,Buffer.from(token)))return reject(403);
  // A new session may arrive while cancellation from the old one is settling.
  if(active?.stopping){
   let timeout;
   await Promise.race([active.complete,new Promise(resolve=>{timeout=setTimeout(resolve,10000);})]);
   clearTimeout(timeout);
  }
  if(socket.destroyed)return;
  if(closing)return reject(503);if(active)return reject(409);
  wss.handleUpgrade(req,socket,head,browser=>{
   const upstream=new WebSocket(address,{headers:{Authorization:`Bearer ${apiKey}`},followRedirects:false,handshakeTimeout:15000,maxPayload:16*1024*1024});
   let bridge,done,attached=false,ended=false;
   const complete=new Promise(r=>done=r);
   const record={complete,stop,get stopping(){return ended;}};active=record;
   const attachTimer=setTimeout(stop,15000);
   function stop(){
    if(ended)return;ended=true;clearTimeout(attachTimer);
    browser.terminate();upstream.terminate();
    Promise.resolve(bridge?.close()).catch(e=>{cleanupError=e;}).finally(()=>{if(active===record)active=null;done();});
   }
   // UI notifications stay on the local connection and contain no executor output.
   const tasks=new Map(),receipts=new Map(),titles=new Map();
   function taskStatus(id,status){
    if(!id||ended)return;
    const previous=tasks.get(id);
    if(status==='queued'&&tasks.has(id))return;
    if(previous===status)return;
    if(['completed','failed','cancelled'].includes(previous))return;
    tasks.set(id,status);
    if(browser.readyState===WebSocket.OPEN)browser.send(JSON.stringify({type:'demo.task',id,status,title:titles.get(id)||'后台任务'}));
   }
   // Every executor, including Pi, enters the same SDK bridge.
   if(delegation==='client')bridge=createDelegationBridge({...runnerOptions,
    run:async(task,context)=>{
     taskStatus(task.delegationId,'running');
     return run(task,context);
    },
    send:frame=>new Promise((resolve,reject)=>{
     if(upstream.readyState!==WebSocket.OPEN){reject(Error('CONNECTION_CLOSED'));return;}
     if(frame.status==='in_progress')taskStatus(frame.delegation_id,'progress');
     if(frame.status==='completed'||frame.status==='failed'){
      receipts.set(frame.event_id,{id:frame.delegation_id,status:frame.status});
      taskStatus(frame.delegation_id,'returning');
     }
     upstream.send(JSON.stringify(frame),error=>error?reject(error):resolve());
    }),
    onError:e=>{if(e.code!=='EXECUTOR_FAILED')stop();},
   });
   upstream.on('open',()=>upstream.send(JSON.stringify({action:'attach_session',memory_scope:'session',delegation:{type:delegation}})));
   upstream.on('message',(bytes,binary)=>{
    try{
     if(binary){if(browser.readyState===WebSocket.OPEN)browser.send(bytes,{binary:true});return;}
     const raw=JSON.parse(bytes.toString());
     if(bridge){
      bridge.handle(raw);
      if(raw.action==='session.delegation.created'&&typeof raw.data?.delegation?.id==='string'){
       const id=raw.data.delegation.id;
       if(!titles.has(id))titles.set(id,taskTitle(raw.data,apiKey));
       taskStatus(id,'queued');
      }
      if(raw.action==='session.delegation.cancelled')taskStatus(raw.data?.delegation_id,'cancelled');
      if(['session.thinking.appended','session.commentary.appended'].includes(raw.action)){
       const receipt=receipts.get(raw.data?.client_event_id);
       if(receipt){receipts.delete(raw.data.client_event_id);taskStatus(receipt.id,receipt.status);}
      }
     }
     const event=filterEvent(raw);if(!event)return;
     if(event.action==='session_attached'){attached=true;clearTimeout(attachTimer);}
     if(event.action.startsWith('session.delegation.')||event.action.endsWith('.appended'))return;
     try{onEvent?.(event,browser);}catch{}
     if(browser.readyState===WebSocket.OPEN)browser.send(JSON.stringify(event).split(apiKey).join('[redacted]'));
    }catch{stop();}
   });
   browser.on('message',(bytes,binary)=>{
    try{
     if(!binary){
      const raw=JSON.parse(bytes.toString());
      // Local control frames (advisor toggle) are handled here and never forwarded.
      if(typeof raw?.type==='string'&&onControl?.(raw,browser))return;
      if(!attached||upstream.readyState!==WebSocket.OPEN)throw Error('NOT_ATTACHED');
      const event=validateRequest(raw);if(!browserActions.has(event.action))throw Error('EVENT_NOT_ALLOWED');upstream.send(JSON.stringify(event));
     }
     else{
      if(!attached||upstream.readyState!==WebSocket.OPEN)throw Error('NOT_ATTACHED');
      upstream.send(bytes,{binary:true});
     }
    }catch{stop();}
   });
   for(const ws of [browser,upstream]){ws.on('close',stop);ws.on('error',stop);}
  });
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(Number(bind.port||80),bind.hostname.replace(/[\[\]]/g,''),resolve);});
 const port=server.address().port;authority=`${bind.hostname}:${port}`;
 return {url:`http://${authority}/#${token}`,close(){return closePromise??=(async()=>{closing=true;const record=active;record?.stop();await record?.complete;await new Promise(r=>wss.close(r));await new Promise((r,j)=>server.close(e=>e?j(e):r()));if(cleanupError)throw cleanupError;})();}};
}
