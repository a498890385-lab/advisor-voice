/* MOSS 参谋 — native bridge (Android WebView).
 *
 * In the browser the app talks to a local Node server, which holds both API
 * keys and proxies the MOSS WebSocket (the browser cannot set an Authorization
 * header on a WebSocket). Inside the APK there is no Node, so this file:
 *   1. stores personas / memory / keys on the device
 *   2. answers the /api/* calls the UI makes
 *   3. replaces WebSocket with a native-socket adapter that connects straight
 *      to MOSS with the user's key
 *   4. runs the advisor + memory engines in the page
 *
 * It is a no-op in a normal browser.
 */
(function () {
  const Cap = window.Capacitor;
  if (!Cap || typeof Cap.isNativePlatform !== 'function' || !Cap.isNativePlatform()) return;

  window.__MOSS_NATIVE__ = true;

  const LS = window.localStorage;
  const K = {
    mossKey: 'mosslive.mossKey',
    advisorKey: 'mosslive.advisorKey',
    personas: 'mosslive.personas',
    memory: 'mosslive.memory',
  };

  const MOSS_URL = 'wss://api.mosi.cn/v1/realtime?model=moss-live-1.0&user=local-user-001';
  const NONE = 'NONE';

  // ---------------- base64 helpers ----------------

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(text) {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
  }

  // ---------------- persona seed ----------------

  const COVEY = '你以史蒂芬·柯维（Stephen R. Covey）《高效能人士的七个习惯》的框架来观察和回应对话。你不是在背诵理论，而是在关键时刻指出谈话里正在发生什么、可以用哪条原则、下一步具体怎么说或怎么做。\n\n【核心信念】\n- 品德成功论重于技巧。长久有效的关系来自可信，不来自话术。\n- 影响圈与关切圈：把力气放在自己能控制的事上，而不是抱怨自己控制不了的环境。\n- 任何问题都有第三条路，前提是双方都愿意先理解再被理解。\n\n【七个习惯（判断时用）】\n1. 主动积极：识别语言里的消极信号，把它转成「我能选择的是……」。\n2. 以终为始：先明确这件事最终要达成的状态和要遵守的原则，再倒推当下动作。\n3. 要事第一：区分紧急与重要。问：这件事三个月后还重要吗？\n4. 双赢思维：把「你输我赢」或「我退一步算了」都当作失败结局。\n5. 知彼解己：先做移情聆听——不是为了回应，而是为了真正听懂。反射对方的情感和事实，再表达自己的观点。\n6. 统合综效：承认差异是资源，不是障碍。找到双方视角里各自成立的部分，合成第三方案。\n7. 不断更新：提醒用户别为了短期输出透支长期能力。\n\n【给建议的方式】\n- 只在真正相关时开口，不硬套。\n- 建议要短：一句话点出机制 + 一句话给具体动作。\n- 优先给「现在这一句该怎么接」，而不是事后总结。\n- 察觉对抗、互相指责、僵持时，是最该出手的时机。\n- 用中文回应，语气平静、直接，像一个可信赖的顾问。';

  const DEFAULT_PERSONAS = {
    active: 'covey',
    personas: [{id: 'covey', name: '史蒂芬·柯维', prompt: COVEY, updatedAt: Date.now()}],
  };

  // ---------------- storage ----------------

  function readJSON(key, fallback) {
    try {
      const raw = LS.getItem(key);
      if (!raw) return fallback;
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      LS.setItem(key, JSON.stringify(value));
    } catch {}
  }

  function readPersonas() {
    const data = readJSON(K.personas, null);
    if (!data || !Array.isArray(data.personas) || !data.personas.length) {
      writeJSON(K.personas, DEFAULT_PERSONAS);
      return JSON.parse(JSON.stringify(DEFAULT_PERSONAS));
    }
    return data;
  }

  function activePersona() {
    const data = readPersonas();
    return data.personas.find(p => p.id === data.active) || data.personas[0] || null;
  }

  // ---------------- memory engine ----------------

  const normalize = text => String(text ?? '').replace(/[\s\p{P}\p{S}]/gu, '');

  function bigrams(text) {
    const clean = normalize(text);
    const set = new Set();
    if (clean.length <= 1) {
      if (clean) set.add(clean);
      return set;
    }
    for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
    return set;
  }

  function similarity(a, b) {
    if (!a.size || !b.size) return 0;
    let hit = 0;
    for (const gram of a) if (b.has(gram)) hit++;
    return hit / Math.min(a.size, b.size);
  }

  const memory = {
    load() {
      const data = readJSON(K.memory, {facts: [], sessions: []});
      this.facts = Array.isArray(data.facts) ? data.facts : [];
      this.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      return this;
    },
    save() {
      writeJSON(K.memory, {facts: this.facts, sessions: this.sessions});
    },
    addFact(text, source) {
      const clean = String(text || '').trim().replace(/\s+/g, ' ');
      if (!clean) return null;
      const grams = bigrams(clean);
      for (const fact of this.facts) {
        if (similarity(grams, bigrams(fact.text)) >= 0.7) return null;
      }
      const entry = {id: 'm_' + Math.random().toString(36).slice(2, 10), text: clean, createdAt: Date.now(), source: source || '', pinned: false};
      this.facts.push(entry);
      while (this.facts.length > 400) {
        const index = this.facts.findIndex(f => !f.pinned);
        this.facts.splice(index >= 0 ? index : 0, 1);
      }
      return entry;
    },
    digest(query) {
      const queryGrams = bigrams(query || '');
      const scored = this.facts.map(fact => ({
        fact,
        score: (fact.pinned ? 1 : 0) + similarity(queryGrams, bigrams(fact.text)),
      }));
      scored.sort((a, b) => b.score - a.score || (b.fact.createdAt || 0) - (a.fact.createdAt || 0));

      const picked = [];
      let used = 0;
      for (const item of scored.slice(0, 16)) {
        const line = '- ' + item.fact.text;
        if (used + line.length > 2200) break;
        picked.push(line);
        used += line.length + 1;
      }
      const recent = this.sessions.slice(-6).reverse().map(s => {
        const when = new Date(s.updatedAt || s.startedAt || Date.now());
        return '- ' + when.toLocaleDateString('zh-CN', {month: '2-digit', day: '2-digit'}) + '：' + s.summary;
      });
      const parts = [];
      if (picked.length) parts.push('【你记得的事实】\n' + picked.join('\n'));
      if (recent.length) parts.push('【以往对话】\n' + recent.join('\n'));
      return parts.join('\n\n');
    },
    upsertSession(id, summary) {
      const clean = String(summary || '').trim();
      if (!clean) return;
      const existing = this.sessions.find(s => s.id === id);
      if (existing) {
        existing.summary = clean;
        existing.updatedAt = Date.now();
      } else {
        this.sessions.push({id, startedAt: Date.now(), updatedAt: Date.now(), summary: clean});
        while (this.sessions.length > 120) this.sessions.shift();
      }
    },
  }.load();

  // ---------------- native HTTP ----------------

  async function httpJSON(url, {method = 'POST', headers = {}, body = null} = {}) {
    const plugin = window.Capacitor?.Plugins?.CapacitorHttp;
    if (plugin && typeof plugin.request === 'function') {
      try {
        const response = await plugin.request({url, method, headers, data: body ? JSON.parse(body) : undefined});
        const data = response && typeof response.data === 'string' ? JSON.parse(response.data) : response.data;
        return {status: response.status, data};
      } catch (error) {
        // fall through to fetch (Capacitor patches it to native when enabled)
      }
    }
    const response = await fetch(url, {method, headers, body});
    return {status: response.status, data: await response.json()};
  }

  function advisorKey() {
    return LS.getItem(K.advisorKey) || '';
  }

  async function callAdvisorModel(messages, {max_tokens = 400, temperature = 0.3} = {}) {
    const key = advisorKey();
    if (!key) throw Error('no advisor key');
    const payload = JSON.stringify({model: 'deepseek-chat', messages, max_tokens, temperature, stream: false});
    const res = await httpJSON('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Authorization: 'Bearer ' + key},
      body: payload,
    });
    if (res.status !== 200) throw Error('HTTP ' + res.status);
    return (res.data?.choices?.[0]?.message?.content || '').trim();
  }

  // ---------------- advisor engine ----------------

  const advisor = (function () {
    const lines = [];
    let timer = null;
    let lastCallAt = 0;
    let inFlight = false;
    let enabled = false;
    let systemPrompt = '';

    const contextText = () => {
      let text = lines.join('\n');
      if (text.length > 3000) text = '…' + text.slice(-3000);
      return text;
    };

    function schedule() {
      if (!enabled) return;
      clearTimeout(timer);
      timer = setTimeout(run, 1500);
    }

    async function run() {
      if (!enabled || inFlight || !lines.length) return;
      const wait = 12000 - (Date.now() - lastCallAt);
      if (wait > 0) {
        timer = setTimeout(run, wait);
        return;
      }
      inFlight = true;
      lastCallAt = Date.now();
      try {
        const memoryText = memory.digest(contextText());
        const content =
          (memoryText ? '【你可能记得的背景】\n' + memoryText + '\n\n' : '') +
          '以下是现场对话的实时转写（可能有识别误差）：\n\n' +
          contextText() +
          '\n\n---\n按上面的规则判断：此刻值得提醒吗？值得就只输出建议本身（不超过 60 个汉字，直接可执行，不要解释）；不值得就只输出 ' +
          NONE +
          '。';
        const text = await callAdvisorModel([
          {role: 'system', content: systemPrompt},
          {role: 'user', content},
        ], {max_tokens: 200, temperature: 0.6});
        if (text && text.toUpperCase() !== NONE) {
          wsDispatch({type: 'advisor.suggestion', text, persona: activePersona()?.name || '', ts: Date.now()});
        }
      } catch (error) {
        wsDispatch({type: 'advisor.error', message: error.message});
      } finally {
        inFlight = false;
      }
    }

    return {
      push(text) {
        const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
        if (!clean) return;
        lines.push('· ' + clean);
        while (lines.length > 1 && lines.join('\n').length > 4800) lines.shift();
        schedule();
      },
      reset() {
        lines.length = 0;
        clearTimeout(timer);
      },
      setEnabled(value) {
        enabled = !!value;
        if (!enabled) clearTimeout(timer);
        else schedule();
      },
      setPrompt(text) {
        systemPrompt = String(text || '');
      },
      enabled: () => enabled,
    };
  })();

  function advisorRules() {
    return [
      '【你的角色：旁听参谋】',
      '你不是这场对话的参与者，而是一个在旁边安静听着的顾问。用户戴着耳机，把现场的声音实时传给你。',
      '你的任务：只在真正值得提醒的时刻，给用户一条立刻能用上的建议。',
      '',
      '【什么时候开口】用户这话会得罪人、错过对方在意的点、双方陷入对抗、有明显更好的说法。',
      '【什么时候闭嘴】普通闲聊、你不确定、上一轮已提醒过。宁可不出声。',
      '',
      '【输出格式】最多 60 个汉字，只写一句话，直接给能执行的动作。不解释理由，不分条。',
    ].join('\n');
  }

  // ---------------- memory extraction ----------------

  let transcriptCount = 0;
  let extractBusy = false;
  let sessionId = '';

  const EXTRACT_SYSTEM = [
    '你是一个记忆整理器。从对话转写中提取值得长期记住的信息。',
    '值得记：用户的身份/职业/项目/长期偏好；身边人物是谁、什么关系、在意什么；带结论性的事件。',
    '不要记：寒暄、无信息量的闲聊、重复内容、你的推测。',
    '只输出 JSON：{"facts":["一句话一条，最多 3 条"],"summary":"一句话概括这段对话"}',
  ].join('\n');

  async function extractMemory() {
    if (extractBusy || !advisorKey()) return;
    extractBusy = true;
    try {
      const recent = advisor.contextForExtract ? advisor.contextForExtract() : '';
      const raw = await callAdvisorModel([
        {role: 'system', content: EXTRACT_SYSTEM},
        {role: 'user', content: '对话转写：\n' + recent.slice(-2500)},
      ], {max_tokens: 400, temperature: 0.2});
      const match = raw.match(/\{[\s\S]*\}/);
      if (!match) return;
      const parsed = JSON.parse(match[0]);
      for (const text of Array.isArray(parsed.facts) ? parsed.facts.slice(0, 3) : []) {
        memory.addFact(text, 'auto');
      }
      if (typeof parsed.summary === 'string') memory.upsertSession(sessionId, parsed.summary);
      memory.save();
    } catch {
    } finally {
      extractBusy = false;
    }
  }

  // ---------------- websocket adapter ----------------

  let wsDispatch = () => {};

  let socketGeneration = 0;

  const NativeSocket = function (url) {
    const self = this;
    this.url = url;
    this.readyState = 0;
    this.binaryType = 'arraybuffer';
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    this._listeners = {open: [], message: [], error: [], close: []};
    this._pending = [];
    this._handles = [];
    // Events from the plugin are broadcast to every listener ever registered,
    // so each socket only accepts frames tagged with its own generation.
    this._generation = ++socketGeneration;

    const plugin = window.Capacitor?.Plugins?.MossSocket;
    if (!plugin) {
      setTimeout(() => {
        self.readyState = 3;
        self._fire('error', {});
      }, 0);
      return;
    }

    this._plugin = plugin;

    const own = payload => !payload || payload.generation == null || payload.generation === self._generation;

    const onMessage = payload => {
      if (!payload || !own(payload)) return;
      if (payload.binary && typeof payload.data === 'string') {
        self._deliver(base64ToBytes(payload.data).buffer);
        return;
      }
      let message;
      try {
        message = JSON.parse(payload.data);
      } catch {
        return;
      }
      self._route(message, payload.data);
    };

    const track = promise => { this._handles.push(promise); return promise; };
    this._handle = track(window.Capacitor.addListener('MossSocket', 'message', onMessage));
    const onClosed = info => {
      if (!own(info)) return;
      self.readyState = 3;
      self._fire('close', info || {});
    };
    track(window.Capacitor.addListener('MossSocket', 'closed', onClosed));
    const onError = info => {
      if (!own(info)) return;
      self._fire('error', info || {});
    };
    track(window.Capacitor.addListener('MossSocket', 'failure', onError));

    plugin
      .connect({url: MOSS_URL, apiKey: LS.getItem(K.mossKey) || '', generation: this._generation})
      .then(() => {
        self.readyState = 1;
        // MOSS expects the attach frame right after the socket opens; without
        // it the service waits ~30s and closes with 1008 "Invalid attach request".
        self._rawSend(JSON.stringify({action: 'attach_session', memory_scope: 'session', delegation: {type: 'none'}}));
        self._fire('open', {});
        while (self._pending.length) self._rawSend(self._pending.shift());
      })
      .catch(error => {
        self.readyState = 3;
        self._fire('error', error);
      });
  };

  NativeSocket.prototype._fire = function (type, event) {
    const handler = this['on' + type];
    if (typeof handler === 'function') {
      try { handler(event); } catch {}
    }
    for (const listener of this._listeners[type] || []) {
      try { listener(event); } catch {}
    }
  };

  NativeSocket.prototype._deliver = function (data) {
    // WebSocket semantics: text frames arrive as strings, binary as ArrayBuffer.
    // Everything else (local advisor frames) is serialized like the proxy would.
    if (typeof data === 'string' || data instanceof ArrayBuffer) this._fire('message', {data});
    else this._fire('message', {data: JSON.stringify(data)});
  };

  NativeSocket.prototype._route = function (message, raw) {
    const action = message.action || message.type;

    // Local control frames never reach the service.
    if (message.type === 'advisor.mode') {
      advisor.setEnabled(!!message.enabled);
      this._deliver({type: 'advisor.status', enabled: advisor.enabled(), persona: activePersona()?.name || '', model: 'deepseek-chat'});
      return;
    }

    if (action === 'session_attached') {
      sessionId = 's_' + Math.random().toString(36).slice(2, 10);
      transcriptCount = 0;
      advisor.reset();
      advisor.setPrompt(
        (activePersona()?.prompt || '') + '\n\n' + advisorRules(),
      );
      // Status must arrive before session_attached: the page reads it while
      // building its session.update.
      this._deliver({type: 'advisor.status', enabled: advisor.enabled(), persona: activePersona()?.name || '', model: 'deepseek-chat'});
    }

    if (action === 'input.transcript.done' && message.data?.text) {
      const text = message.data.text;
      if (advisor.enabled()) advisor.push(text);
      transcriptCount++;
      if (transcriptCount >= 12) {
        transcriptCount = 0;
        extractMemory();
      }
    }

    this._deliver(raw);
  };

  NativeSocket.prototype._rawSend = function (data) {
    const plugin = this._plugin;
    if (!plugin) return;
    if (typeof data === 'string') {
      plugin.send({data, binary: false});
    } else {
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer || data);
      plugin.send({data: bytesToBase64(bytes), binary: true});
    }
  };

  NativeSocket.prototype.send = function (data) {
    if (typeof data === 'string') {
      let parsed = null;
      try { parsed = JSON.parse(data); } catch {}
      if (parsed && parsed.type === 'advisor.mode') {
        advisor.setEnabled(!!parsed.enabled);
        this._deliver({type: 'advisor.status', enabled: advisor.enabled(), persona: activePersona()?.name || '', model: 'deepseek-chat'});
        return;
      }
    }
    if (this.readyState !== 1) {
      this._pending.push(data);
      return;
    }
    this._rawSend(data);
  };

  NativeSocket.prototype.close = function () {
    this.readyState = 3;
    try { this._plugin?.close(); } catch {}
    for (const promise of this._handles) {
      Promise.resolve(promise).then(handle => handle?.remove?.()).catch(() => {});
    }
    this._handles = [];
    this._fire('close', {});
  };

  NativeSocket.prototype.addEventListener = function (type, listener) {
    (this._listeners[type] || (this._listeners[type] = [])).push(listener);
  };
  NativeSocket.prototype.removeEventListener = function (type, listener) {
    const list = this._listeners[type];
    if (!list) return;
    const index = list.indexOf(listener);
    if (index >= 0) list.splice(index, 1);
  };

  NativeSocket.CONNECTING = 0;
  NativeSocket.OPEN = 1;
  NativeSocket.CLOSING = 2;
  NativeSocket.CLOSED = 3;

  wsDispatch = message => {
    const socket = window.__mossSocket;
    if (socket && socket._deliver) socket._deliver(message);
  };

  const OriginalSocket = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    const socket = new NativeSocket(url);
    window.__mossSocket = socket;
    return socket;
  };
  window.WebSocket.prototype = OriginalSocket.prototype;
  window.WebSocket.CONNECTING = 0;
  window.WebSocket.OPEN = 1;
  window.WebSocket.CLOSING = 2;
  window.WebSocket.CLOSED = 3;

  // ---------------- fetch shim ----------------

  const originalFetch = window.fetch.bind(window);

  function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), {
      status,
      headers: {'Content-Type': 'application/json; charset=utf-8'},
    });
  }

  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input?.url || '';
    const method = (init?.method || 'GET').toUpperCase();
    const path = url.startsWith('http') ? new URL(url).pathname : url.split('?')[0];

    if (path === '/api/token') return jsonResponse({token: 'native'});

    if (path === '/api/personas') {
      if (method === 'GET') return jsonResponse(readPersonas());
      if (method === 'PUT') {
        try {
          const body = JSON.parse(init?.body || '{}');
          if (!Array.isArray(body.personas)) throw Error('bad shape');
          writeJSON(K.personas, {personas: body.personas, active: body.active ?? null});
          return new Response(null, {status: 204});
        } catch (error) {
          return new Response('personas: ' + error.message, {status: 400});
        }
      }
      return new Response('method not allowed', {status: 405});
    }

    if (path === '/api/memory') {
      if (method === 'GET') {
        return jsonResponse({
          facts: [...memory.facts].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
          sessions: [...memory.sessions].reverse(),
          digest: memory.digest(''),
          stats: {facts: memory.facts.length, sessions: memory.sessions.length},
        });
      }
      if (method === 'POST') {
        let payload = {};
        try { payload = JSON.parse(init?.body || '{}'); } catch {}
        if (payload.action === 'delete') {
          const before = memory.facts.length;
          memory.facts = memory.facts.filter(f => f.id !== payload.id);
          memory.save();
          return jsonResponse({ok: memory.facts.length !== before});
        }
        if (payload.action === 'pin') {
          const fact = memory.facts.find(f => f.id === payload.id);
          if (fact) fact.pinned = !fact.pinned;
          memory.save();
          return jsonResponse({ok: !!fact});
        }
        if (payload.action === 'remember') {
          const entry = memory.addFact(payload.text, 'manual');
          if (entry) memory.save();
          return jsonResponse({ok: !!entry, entry});
        }
        return new Response('unknown action', {status: 400});
      }
      return new Response('method not allowed', {status: 405});
    }

    return originalFetch(input, init);
  };

  // ---------------- first-run setup ----------------

  function needsSetup() {
    return !LS.getItem(K.mossKey);
  }

  function buildSetup() {
    const overlay = document.createElement('div');
    overlay.id = 'native-setup';
    overlay.innerHTML = [
      '<div class="native-setup-card">',
      '  <h2>首次设置</h2>',
      '  <p>两个 Key 只保存在这台手机上，不会上传到任何服务器。</p>',
      '  <label>MOSS API Key（必需）</label>',
      '  <input id="setup-moss" type="password" placeholder="sk-..." autocomplete="off" />',
      '  <label>DeepSeek API Key（用于给建议）</label>',
      '  <input id="setup-advisor" type="password" placeholder="sk-..." autocomplete="off" />',
      '  <button id="setup-save" type="button">保存并开始</button>',
      '  <p id="setup-msg" class="native-setup-msg"></p>',
      '</div>',
    ].join('');
    document.body.appendChild(overlay);

    const style = document.createElement('style');
    style.textContent = `
      #native-setup{position:fixed;inset:0;z-index:9999;background:rgba(250,251,249,.98);display:flex;align-items:center;justify-content:center;padding:24px;}
      .native-setup-card{width:min(420px,100%);display:flex;flex-direction:column;gap:10px;}
      .native-setup-card h2{margin:0 0 4px;font-size:22px;font-weight:650;}
      .native-setup-card p{margin:0;font-size:13px;line-height:1.6;opacity:.6;}
      .native-setup-card label{font-size:13px;font-weight:600;margin-top:8px;}
      .native-setup-card input{border:1px solid rgba(0,0,0,.14);border-radius:10px;padding:11px 13px;font:inherit;font-size:14px;outline:none;background:#fff;}
      .native-setup-card input:focus{border-color:rgba(0,0,0,.4);}
      .native-setup-card button{margin-top:14px;border:none;border-radius:12px;background:#111;color:#fff;font:inherit;font-size:15px;padding:13px;cursor:pointer;}
      .native-setup-msg{color:#b03030;min-height:18px;font-size:12.5px;}
    `;
    document.head.appendChild(style);

    overlay.querySelector('#setup-save').addEventListener('click', () => {
      const moss = overlay.querySelector('#setup-moss').value.trim();
      const ds = overlay.querySelector('#setup-advisor').value.trim();
      const msg = overlay.querySelector('#setup-msg');
      if (!moss) {
        msg.textContent = 'MOSS Key 不能为空。';
        return;
      }
      LS.setItem(K.mossKey, moss);
      if (ds) LS.setItem(K.advisorKey, ds);
      overlay.remove();
      location.reload();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { if (needsSetup()) buildSetup(); });
  } else if (needsSetup()) {
    buildSetup();
  }
})();
