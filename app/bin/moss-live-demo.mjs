#!/usr/bin/env node
import {readFile, writeFile, mkdir, access, realpath} from 'node:fs/promises';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createPiRunner} from '@mossai/mosslive/pi';
import {startLocalClient} from '../runtime/server.mjs';
import {createInterface} from 'node:readline/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const release = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const sdkRelease = JSON.parse(await readFile(new URL('../package.json',import.meta.resolve('@mossai/mosslive')),'utf8'));
const defaultConfig = 'moss-live.config.json';

export function parseArgs(argv) {
  let command='start', config=defaultConfig, explicit=false;
  if (argv[0] && !argv[0].startsWith('-')) command=argv.shift();
  while (argv.length) {
    const key=argv.shift();
    if (key==='--help' || key==='-h') command='help';
    else if (key==='--version') command='version';
    else if (key==='--config' && argv.length) {config=argv.shift(); explicit=true;}
    else throw Error(`Unknown or incomplete option: ${key}`);
  }
  if (!['init','start','doctor','help','version'].includes(command)) throw Error('Expected init, start or doctor');
  return {command, config:resolve(config), explicit};
}

export function validateConfig(c) {
  if (!c || typeof c!=='object' || !c.moss || typeof c.moss!=='object') throw Error('Configuration requires moss settings.');
  for (const key of Object.keys(c)) if (!['listen','moss','harness','pi','summarize_long_results','max_concurrency','max_queue','execution_timeout_seconds','disconnect_policy','adapter','max_progress_bytes','max_pending_writes','max_task_records','ack_timeout_ms','cancel_grace_ms','summarizer'].includes(key)) throw Error(`Unknown configuration field: ${key}`);
  for (const key of Object.keys(c.moss)) if (!['url','model','key_env','user','delegation'].includes(key)) throw Error(`Unknown moss setting: ${key}`);
  if (!['none','client'].includes(c.moss.delegation)) throw Error('moss.delegation must be none or client.');
  if (c.harness!==undefined && !['pi','custom','mock'].includes(c.harness)) throw Error('Unsupported harness.');
  const url=new URL(c.moss.url);
  if ((url.protocol!=='wss:' && !(url.protocol==='ws:' && ['127.0.0.1','[::1]','localhost'].includes(url.hostname))) || url.username || url.password || url.search || url.hash)
    throw Error('Use a WSS URL without credentials or query parameters (loopback WS is supported for development).');
  for (const name of [c.moss.key_env, ...(c.moss.delegation==='client' && !['mock','custom'].includes(c.harness) ? [c.pi?.key_env] : [])])
    if (typeof name!=='string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw Error('Credentials must use valid environment variable names.');
  if (c.moss.delegation==='client' && !['mock','custom'].includes(c.harness)) {
    if (c.pi?.key_env===c.moss.key_env) throw Error('Use separate MOSS and backend credential variables.');
    if (c.pi.version && c.pi.version!==sdkRelease.dependencies['@earendil-works/pi-coding-agent']) throw Error('Pi version differs from the bundled dependency.');
    if (c.pi.argv && JSON.stringify(c.pi.argv)!=='["pi"]') throw Error('The npm launcher manages Pi automatically. Remove pi.argv or use ["pi"].');
  }
  if(c.summarize_long_results===true)throw Error('Set summarizer to a module exporting summarizeResult(result, task, context).');
  if(c.summarizer!==undefined&&(typeof c.summarizer!=='string'||!c.summarizer.trim()))throw Error('summarizer must be a module path.');
  if(c.disconnect_policy!==undefined && c.disconnect_policy!=='cancel')throw Error('Only cancel disconnect policy is supported.');
  if(c.harness==='custom' && typeof c.adapter!=='string')throw Error('Custom harness requires adapter module path.');
  return c;
}

async function exists(path) {try {await access(path);return true;} catch {return false;}}

async function init(path) {
  if (await exists(path)) throw Error('Configuration already exists; edit it or select another --config path.');
  const c=JSON.parse(await readFile(join(root,'config/config.example.json'),'utf8'));
  if (!process.stdin.isTTY) throw Error('Interactive initialization needs a terminal. Copy config/config.example.json and run with --config instead.');
  const rl=createInterface({input:process.stdin,output:process.stdout});
  const ask=async (label,value='') => (await rl.question(`${label}${value ? ` [${value}]` : ''}: `)).trim() || value;
  try {
    c.moss.url=await ask('MOSS WebSocket URL',c.moss.url);
    c.moss.user=await ask('End-user ID (optional)');
    c.pi.provider=await ask('Backend provider','custom');
    c.pi.model=await ask('Backend model');
    c.pi.base_url=await ask('Backend base URL',c.pi.provider==='openai' ? 'https://api.openai.com/v1' : c.pi.provider==='anthropic' ? 'https://api.anthropic.com' : '');
    c.pi.api=c.pi.provider==='anthropic' ? 'anthropic-messages' : 'openai-completions';
    if (!c.pi.model || !c.pi.base_url) throw Error('Backend model and base URL are required.');
    validateConfig(c);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,JSON.stringify(c,null,2)+'\n',{mode:0o600,flag:'wx'});
    console.log(`Created ${path}. Keys are not stored in this file. Default tools are read-only.`);
  } finally {rl.close();}
}

// The secret is read without echo and remains in this process's environment.
async function secret(label) {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) throw Error(`Set ${label} in your environment before starting.`);
  return new Promise((resolve,reject)=>{
    let value=''; const input=process.stdin; const previous=input.isRaw;
    process.stdout.write(`${label} (hidden, not saved): `);
    input.setRawMode(true); input.resume(); input.setEncoding('utf8');
    const finish=(error)=>{input.off('data',onData);input.setRawMode(previous);input.pause();process.stdout.write('\n');error?reject(error):resolve(value);};
    const onData=chunk=>{for (const c of chunk) {
      if(c==='\u0003'){finish(Error('Cancelled.'));return;}
      if(c==='\r'||c==='\n'){finish(value ? null : Error('A credential is required.'));return;}
      if(c==='\u007f'||c==='\b')value=Array.from(value).slice(0,-1).join('');
      else if(c>=' ')value+=c;
    }};
    input.on('data',onData);
  });
}

export async function launch({command,config,explicit}) {
  if (!(await exists(config))) {
    if(command==='doctor'||explicit)throw Error('Configuration file not found.');
    await init(config);
  }
  let c;
  try {c=JSON.parse(await readFile(config,'utf8'));} catch {throw Error('Cannot read configuration JSON.');}
  validateConfig(c);
  const refs=[c.moss.key_env];
  if(c.moss.delegation==='client'&&!['mock','custom'].includes(c.harness))refs.push(c.pi.key_env);
  for(const ref of refs)if(!process.env[ref]){
    if(command==='doctor')throw Error(`Missing environment variable: ${ref}`);
    process.env[ref]=await secret(ref);
  }
  const base=dirname(config);
  let summarizeResult;
  if(c.summarizer){
    const module=await import(pathToFileURL(resolve(base,c.summarizer)));
    if(typeof module.summarizeResult!=='function')throw Error('Summarizer must export summarizeResult(result, task, context).');
    summarizeResult=module.summarizeResult;
  }
  let run=async()=>{throw Error('NO_EXECUTOR_CONFIGURED');};
  if(c.moss.delegation==='client'){
    if(c.harness==='custom'){
      const adapter=await import(pathToFileURL(resolve(base,c.adapter)));
      if(typeof adapter.createRunner!=='function')throw Error('Adapter must export createRunner().');
      run=await adapter.createRunner();
      if(typeof run!=='function')throw Error('createRunner() must return a run function.');
    }else if(c.harness==='mock')run=async(task,{signal})=>{signal.throwIfAborted();return 'Demo: '+task.objective;};
    else{
      const p=c.pi;
      if(!p.workspace||!p.agent_dir)throw Error('Pi workspace and agent_dir are required.');
      const workspaceRoot=resolve(base,p.workspace);
      if(command==='start')await mkdir(workspaceRoot,{recursive:true});
      run=createPiRunner({workspaceRoot,stateDir:resolve(base,p.agent_dir),provider:p.provider,model:p.model,baseUrl:p.base_url,api:p.api,keyEnv:p.key_env,tools:p.tools,cancelGraceMs:p.cancel_grace_ms,contextWindow:p.context_window,maxTokens:p.max_tokens,thinking:p.thinking,reasoning:p.reasoning,maxProgressBytes:c.max_progress_bytes,
        extensions:p.extensions?.map(x=>resolve(base,x)),skills:p.skills?.map(x=>resolve(base,x)),promptTemplates:p.prompt_templates?.map(x=>resolve(base,x)),themes:p.themes?.map(x=>resolve(base,x)),contextFiles:p.context_files?.map(x=>resolve(base,x)),mcpConfigFile:p.mcp_config_file?resolve(base,p.mcp_config_file):undefined,passEnv:p.pass_env});
    }
  }
  if(command==='doctor'){
    await run.check?.();
    console.log('Configuration and offline checks passed. Remote credentials and model execution were not tested.');return 0;
  }
  const server=await startLocalClient({listen:c.listen,url:c.moss.url,apiKey:process.env[c.moss.key_env],model:c.moss.model,user:c.moss.user,delegation:c.moss.delegation,run,maxConcurrency:c.max_concurrency,maxQueue:c.max_queue,executionTimeoutMs:(c.execution_timeout_seconds??600)*1000,maxProgressBytes:c.max_progress_bytes,maxPendingWrites:c.max_pending_writes,maxTaskRecords:c.max_task_records,ackTimeoutMs:c.ack_timeout_ms,cancelGraceMs:c.cancel_grace_ms,summarizeResult});
  console.log(`Open ${server.url}`);
  await new Promise((resolve,reject)=>{
    const stop=()=>{process.off('SIGINT',stop);process.off('SIGTERM',stop);server.close().then(resolve,reject);};
    process.on('SIGINT',stop);process.on('SIGTERM',stop);
  });return 0;
}

export async function main(argv=process.argv.slice(2)) {
  const args=parseArgs(argv);
  if(args.command==='version'){console.log(release.version);return;}
  if(args.command==='help'){
    console.log('MOSS-Live browser example\n\n  moss-live demo [start] [--config path]   Start; initialize interactively if needed\n  moss-live demo init [--config path]      Create configuration without saving keys\n  moss-live demo doctor --config path     Offline configuration and Pi check\n  moss-live demo --version\n\nRequires Node >=22.19.0. Runs Pi on your machine, not on the API service.');return;
  }
  if(args.command==='init'){await init(args.config);return;}
  process.exitCode=await launch(args);
}
if(process.argv[1] && pathToFileURL(await realpath(resolve(process.argv[1]))).href===import.meta.url)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
