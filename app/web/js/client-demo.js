import {createProductView} from './product-view.js';
import {PublicSession} from './public-session.js';
import {Speaker} from './speaker.js';
import {Microphone} from './mic.js';
import {store as personaStore, mountPersonaUI} from './personas.js';
import {mountAdvisorUI} from './advisor.js';
import {mountMemoryUI} from './memory.js';

const status = document.querySelector('#status');
const transcript = document.querySelector('#transcript');
const startButton = document.querySelector('#start');

// Persona settings are stored server-side; the drawer fills in from this store.
mountPersonaUI({button: document.querySelector('#btn-personas')});
await personaStore.load();

// Visible persona switcher on the main screen.
const personaChipName = document.querySelector('#persona-chip-name');
function syncPersonaChip() {
  if (personaChipName) personaChipName.textContent = personaStore.current()?.name || '未选择';
}
syncPersonaChip();
window.addEventListener('mosslive:personachange', syncPersonaChip);
document.querySelector('#btn-persona-select')?.addEventListener('click', () => {
  document.querySelector('#btn-personas')?.click();
});
let token = location.hash.slice(1);
try {
  if (token) sessionStorage.setItem('mosslive.connectionToken', token);
  else token = sessionStorage.getItem('mosslive.connectionToken') || '';
} catch {}
history.replaceState(null, '', location.pathname);

// The token is stable across restarts; fetch it when the URL has none so a
// plain bookmark to the local address still works.
if (!token) {
  try {
    const response = await fetch('/api/token', {cache: 'no-store'});
    if (response.ok) token = (await response.json()).token || '';
  } catch {}
}
if (token) {
  try { sessionStorage.setItem('mosslive.connectionToken', token); } catch {}
}
let socket, mic, ctx, timer, session;
let epoch = 0;
let attached = false;

// Everything the service needs to know about the current session: memory,
// persona, and the mode prompt. Reused for live persona switches.
async function buildSessionUpdate() {
  const sessionUpdate = {tools: [{
    type: 'function', name: 'get_local_time', description: 'Get the time on the customer device',
    parameters: {type: 'object', properties: {}, additionalProperties: false},
  }]};
  // Long-term memory: what the assistant has learned about this user.
  let memoryText = '';
  try {
    const response = await fetch('/api/memory', {cache: 'no-store'});
    if (response.ok) memoryText = (await response.json()).digest || '';
  } catch {}

  // Inject the selected persona so the assistant reasons in that framework.
  const instructionsParts = [];
  if (memoryText) instructionsParts.push('【长期记忆 · 你之前记住的事】\n' + memoryText);
  const personaText = personaStore.instructions();
  if (personaText) instructionsParts.push(personaText);
  if (mode === 'listen') {
    instructionsParts.push('【旁听模式】你正在旁听一场真实对话，用户戴着耳机。全程不要说话、不要插话、不要附和、不要总结、不要回应闲聊，只安静记录。用户会在结束后单独向你索取复盘。');
  } else {
    instructionsParts.push('【对话模式】你是用户的语音助手，也是他选定的人物。直接开口说话回答他：能出声，不要只吐文字；先接判断再给理由，简短不啰嗦。');
  }
  let instructions = instructionsParts.join('\n\n');
  const instructionChars = Array.from(instructions).length;
  if (instructionChars > 16000) {
    instructions = Array.from(instructions).slice(0, 16000).join('');
    // 以前这里是静默截断，技能装了一半也不告诉你。现在至少说一声。
    const warn = document.querySelector('#stream-status');
    if (warn) warn.textContent = '人物设定过长，已截断 ' + (instructionChars - 16000) + ' 字';
  }
  if (instructions) sessionUpdate.instructions = instructions;
  const persona = personaStore.personaPayload();
  if (persona) sessionUpdate.persona = persona;
  return sessionUpdate;
}

// Switching persona from the drawer applies to the live conversation.
window.addEventListener('mosslive:personachange', () => {
  const current = epoch;
  if (current === 0 || !attached || !socket || socket.readyState !== WebSocket.OPEN) return;
  buildSessionUpdate().then(sessionUpdate => {
    if (current !== epoch || !socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({action: 'session.update', session: sessionUpdate}));
    const hintEl = document.querySelector('#stream-status');
    if (hintEl) hintEl.textContent = '已切换人物：' + (personaStore.current()?.name || '');
  }).catch(() => {});
});

// Advisor: server-side suggestion engine. Muting the speaker turns the voice
// assistant into a listener so the suggestions are the only thing that shows up.
const advisorUI = mountAdvisorUI({
  // 参谋建议不再控制音量：说不了话是之前最大的问题，这里彻底解耦。
  onSync() {},
  onModeChange(enabled) {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({type: 'advisor.mode', enabled}));
    }
  },
});

// talk   = 一对一语音对话，它开口说话
// listen = 旁听别人的对话，全程不出声，结束后出复盘
let mode = 'talk';
try {
  mode = localStorage.getItem('mosslive.mode') === 'listen' ? 'listen' : 'talk';
} catch {}

function applyMode(next, persist = true) {
  mode = next === 'listen' ? 'listen' : 'talk';
  if (persist) {
    try { localStorage.setItem('mosslive.mode', mode); } catch {}
  }
  document.body.dataset.mode = mode;
  document.querySelectorAll('[data-mode]').forEach(chip => {
    chip.classList.toggle('is-on', chip.dataset.mode === mode);
    chip.setAttribute('aria-pressed', String(chip.dataset.mode === mode));
  });
  if (session?.speaker?.setMuted) session.speaker.setMuted(mode === 'listen');
}

mountMemoryUI({button: document.querySelector('#btn-memory')});
const view = typeof createProductView === 'function' ? createProductView() : null;
view?.state('offline');
let muted = false;
const muteButton = document.querySelector('#btn-mute');
if (muteButton) muteButton.onclick = () => {
  if (!mic || !socket || socket.readyState !== WebSocket.OPEN) return;
  muted = !muted; mic.setMuted(muted);
  socket.send(JSON.stringify({action: 'mic_state', enabled: !muted}));
  view?.muted(muted);
};

function stop() {
  ++epoch;
  attached = false;
  mic?.close();
  mic = null;
  session?.close();
  clearInterval(timer);
  const oldSocket = socket; socket = null;
  const closed = new Promise(resolve => {
    if (!oldSocket || oldSocket.readyState === WebSocket.CLOSED) return resolve();
    const timeout = setTimeout(resolve, 5000);
    oldSocket.addEventListener('close', () => { clearTimeout(timeout); resolve(); }, {once: true});
    if (oldSocket.readyState < WebSocket.CLOSING) oldSocket.close();
  });
  if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
  startButton.disabled = false;
  muted = false;
  return closed;
}
document.querySelector('#stop').onclick = () => {
  const full = mode === 'listen' ? fullTranscript() : '';
  status.textContent = 'Disconnected; task cancellation requested';
  stop();
  view?.state('offline', '对话已结束');
  if (mode === 'listen') summarize(full);
};

// 旁听模式下的完整转写：本次会话所有输入（对方说的话 + 你说的话）。
function fullTranscript() {
  const parts = [];
  try {
    if (session?.inputs) for (const text of session.inputs.values()) if (text) parts.push(text);
    if (session?.transcript) parts.push(session.transcript);
  } catch {}
  return parts.join('\n').trim();
}

const summaryPanel = document.querySelector('#summary-panel');
const summaryBody = document.querySelector('#summary-body');
document.querySelector('#btn-close-summary')?.addEventListener('click', () => {
  if (summaryPanel) summaryPanel.hidden = true;
});

function showSummary(text) {
  if (!summaryPanel || !summaryBody) return;
  summaryBody.textContent = text;
  summaryPanel.hidden = false;
  summaryPanel.scrollTop = 0;
}

async function summarize(transcript) {
  if (!transcript || transcript.length < 20) {
    showSummary('这场谈话太短，没有可复盘的内容。');
    return;
  }
  showSummary('正在复盘…');
  try {
    const response = await fetch('/api/summarize', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({transcript}),
    });
    const data = await response.json();
    showSummary(data.summary || data.detail || '复盘失败');
  } catch (error) {
    showSummary('复盘失败：' + error.message);
  }
}

async function startConversation() {
  const current = ++epoch;
  try {
    startButton.disabled = true;
    view?.reset(); view?.state('connecting');
    ctx = new AudioContext({sampleRate: 48000});
    await ctx.resume();
    if (current !== epoch) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/connect?token=${encodeURIComponent(token)}`);
    socket = ws;
    ws.binaryType = 'arraybuffer';
    const send = message => {
      if (current === epoch && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    session = new PublicSession(send);
    session.speaker = new Speaker({ctx, ledger: session.ledger, onMessages: messages => session.messages(messages)});
    // 只有旁听模式才静音；对话模式必须出声。
    session.speaker.setMuted(mode === 'listen');
    timer = setInterval(() => { session.speaker.tick(ctx.currentTime); view?.playback(session.speaker, ctx.currentTime); }, 10);
    ws.onmessage = async event => {
      if (current !== epoch) return;
      try {
        if (typeof event.data !== 'string') {
          session.audio(event.data);
          return;
        }
        const message = JSON.parse(event.data);
        if (message.type === 'advisor.suggestion') { advisorUI?.add(message.text, message.persona); return; }
        if (message.type === 'advisor.status') { advisorUI?.status(message); return; }
        if (message.type === 'advisor.error') { advisorUI?.error(message.message); return; }
        if (message.type === 'demo.task') { view?.task(message); return; }
        session.text(message);
        view?.message(message);
        if (message.action === 'session_attached') {
          attached = true;
          send({action: 'media.mode', binary_protocol: 'tagged-v1'});
          send({action: 'session.update', session: await buildSessionUpdate()});
        }
        if (message.action === 'session.updated') {
          if (message.data.error) throw Error(message.data.error);
          if (!mic) {
            view?.waitingForMicrophone();
            const opened = await Microphone.open({ctx, onLevel: level => { if (current === epoch) view?.level(level); }, onFrame: frame => {
              if (current === epoch && ws.readyState === WebSocket.OPEN) {
                const pcm = new Uint8Array(frame);
                const tagged = new Uint8Array(pcm.length + 1);
                tagged.set(pcm, 1); // tagged-v1 PCM tag is zero.
                ws.send(tagged);
              }
            }});
            if (current !== epoch) { opened.close(); return; }
            mic = opened;
            await mic.start();
            if (current !== epoch) return;
            send({action: 'mic_state', enabled: true});
            status.textContent = 'Connected — microphone active';
            view?.state('connected');
          }
        }
        if (message.action === 'error') status.textContent = 'Request error: ' + message.data?.error?.code;
        if (!view) transcript.textContent = [session.transcript, ...session.inputs.values(), ...session.outputs.values()].join('\n');
      } catch (error) {
        console.error('SESSION_ERROR', error && error.message, error && error.stack);
        if (current === epoch) { status.textContent = error.message; stop(); view?.state('error'); }
      }
    };
    ws.onerror = () => {
      if (current !== epoch) return;
      const detail = token ? '连接失败：请刷新页面重试' : '缺少访问令牌：请从桌面的 MOSS-Live 图标重新打开';
      stop();
      view?.state('error', detail);
      const hintEl = document.querySelector('#stream-status');
      if (hintEl) hintEl.textContent = detail;
    };
    ws.onclose = () => {
      if (current === epoch) { status.textContent = 'Disconnected; task cancellation requested'; stop(); view?.state('offline', '连接已断开'); }
    };
  } catch (error) {
    if (current === epoch) { status.textContent = error.message; stop(); view?.state('error'); }
  }
}

const streamStatus = document.querySelector('#stream-status');
document.querySelectorAll('[data-mode]').forEach(chip => {
  chip.onclick = () => {
    applyMode(chip.dataset.mode);
    if (streamStatus && !session) {
      streamStatus.textContent = mode === 'listen'
        ? '旁听中 · 全程不出声，结束后出复盘'
        : '今天想聊些什么？';
    }
  };
});
applyMode(mode, false);

startButton.onclick = startConversation;
document.querySelector('#btn-new-session').onclick = async () => {
  const closed = stop();
  const current = epoch;
  view?.reset(); view?.state('connecting', '正在新建会话');
  await closed;
  if (current === epoch) await startConversation();
};
