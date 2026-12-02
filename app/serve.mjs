// MOSS-Live local server: personas + advisor mode.
// Reads ../moss-live.config.json. Keys never leave this process.

import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes} from 'node:crypto';
import {startLocalClient} from './runtime/server.mjs';
import {createAdvisor} from './runtime/advisor.mjs';
import {createMemoryStore} from './runtime/memory.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(root, '..', 'moss-live.config.json');
const personaPath = resolve(root, 'data', 'personas.json');
const tokenPath = resolve(root, 'data', 'session-token.txt');

// A stable access token: reloads and bookmarks keep working across restarts.
// Regenerate by deleting data/session-token.txt.
let sessionToken = '';
try {
  sessionToken = (await readFile(tokenPath, 'utf8')).trim();
} catch {}
if (!/^[a-f0-9]{64}$/.test(sessionToken)) {
  sessionToken = randomBytes(32).toString('hex');
  try {
    await mkdir(dirname(tokenPath), {recursive: true});
    await writeFile(tokenPath, sessionToken + '\n', {mode: 0o600});
  } catch (error) {
    console.error('Warning: cannot persist access token: ' + error.message);
  }
}

let config;
try {
  config = JSON.parse(await readFile(configPath, 'utf8'));
} catch (error) {
  console.error('Cannot read ' + configPath + ': ' + error.message);
  process.exit(2);
}

const moss = config.moss || {};
const keyEnv = moss.key_env || 'MOSS_API_KEY';
const apiKey = process.env[keyEnv];
if (!apiKey) {
  console.error('Missing ' + keyEnv + ' in the environment.');
  process.exit(2);
}

// ---------- advisor ----------

const advisorConfig = config.advisor || {};
const advisorKeyEnv = advisorConfig.key_env || 'DEEPSEEK_API_KEY';
const advisorKey = process.env[advisorKeyEnv] || '';
// 默认关闭：助手本身要开口说话，参谋引擎只在用户主动打开"实时提示"时才跑。
// 之前它默认开启，顺带把扬声器静音，结果助手永远不说话——这是那个错误的根源。
const advisorEnabledAtBoot = false;

let browserRef = null;
let currentPersonaName = '';

async function readActivePersona() {
  try {
    const data = JSON.parse(await readFile(personaPath, 'utf8'));
    const list = Array.isArray(data.personas) ? data.personas : [];
    const active = list.find(p => p.id === data.active) || list[0] || null;
    return active;
  } catch {
    return null;
  }
}

const startupPersona = await readActivePersona();
currentPersonaName = startupPersona?.name || '';

function advisorSystemPrompt(persona) {
  const base = persona?.prompt?.trim() || '';
  const advisorRules = [
    '【你的角色：旁听参谋】',
    '你不是这场对话的参与者，而是一个在旁边安静听着的顾问。用户戴着耳机，把现场的声音实时传给你。',
    '你看到的是对话转写文字，可能有人说话、也可能是多人对话。',
    '你的任务：只在真正值得提醒的时刻，给用户一条立刻能用上的建议。',
    '',
    '【什么时候开口】',
    '- 用户这话说得会得罪人、把关系搞僵；',
    '- 用户错过了对方真正在意的点；',
    '- 双方明显陷入对抗、互相指责、僵持；',
    '- 有一个明显更好的说法或下一步。',
    '',
    '【什么时候闭嘴】',
    '- 普通闲聊、寒暄、没有决策含义的内容；',
    '- 你不确定对方意图；',
    '- 上一轮已经提醒过、现在只是重复。',
    '宁可不出声，也不要打断用户的思路。',
    '',
    '【输出格式】',
    '- 最多 60 个汉字，只写一句话。',
    '- 直接给能执行的动作或能说的话。',
    '- 不解释理由，不说「你应该」，不分条列举。',
  ].join('\n');
  return base ? base + '\n\n' + advisorRules : advisorRules;
}

// ---------- memory + shared model call ----------

const memoryPath = resolve(root, 'data', 'memory.json');
const advisorModel = advisorConfig.model || 'deepseek-chat';
const advisorBase = (advisorConfig.base_url || 'https://api.deepseek.com').replace(/\/+$/, '');

async function callLLM(messages, {max_tokens = 400, temperature = 0.3} = {}) {
  const response = await fetch(advisorBase + '/chat/completions', {
    method: 'POST',
    headers: {Authorization: 'Bearer ' + advisorKey, 'Content-Type': 'application/json'},
    body: JSON.stringify({model: advisorModel, messages, max_tokens, temperature, stream: false}),
    signal: AbortSignal.timeout(45000),
  });
  if (!response.ok) throw Error('HTTP ' + response.status + ' ' + (await response.text()).slice(0, 200));
  const data = await response.json();
  return (data.choices?.[0]?.message?.content || '').trim();
}

const memory = createMemoryStore({filePath: memoryPath, callLLM});
const memStats = await memory.load();
console.log('Memory: ' + memStats.facts + ' facts, ' + memStats.sessions + ' sessions');

// Rolling transcript window used for retrieval and extraction.
let recentLines = [];
function pushRecent(text) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  recentLines.push(clean);
  while (recentLines.length > 1 && recentLines.join('\n').length > 3000) recentLines.shift();
}

const advisor = createAdvisor({
  baseUrl: advisorConfig.base_url || 'https://api.deepseek.com',
  apiKey: advisorKey,
  model: advisorModel,
  systemPrompt: advisorSystemPrompt(startupPersona),
  minIntervalMs: Math.max(3000, Number(advisorConfig.min_interval_seconds || 12) * 1000),
  settleMs: Number(advisorConfig.settle_ms || 1500),
  memoryProvider: query => (advisorKey ? memory.digest(query) : ''),
  onSuggestion(text) {
    console.log('[advisor] ' + text);
    if (browserRef?.readyState === 1) {
      browserRef.send(JSON.stringify({type: 'advisor.suggestion', text, persona: currentPersonaName, ts: Date.now()}));
    }
  },
  onError(error) {
    console.error('[advisor] error: ' + error.message);
    if (browserRef?.readyState === 1) {
      browserRef.send(JSON.stringify({type: 'advisor.error', message: error.message}));
    }
  },
});
advisor.setEnabled(advisorEnabledAtBoot);

// ---------- server ----------

let handle;
try {
  handle = await startLocalClient({
    listen: config.listen || '0.0.0.0:17860',
    url: moss.url || 'wss://api.mosi.cn/v1/realtime',
    apiKey,
    model: moss.model || 'moss-live-1.0',
    user: moss.user || undefined,
    delegation: moss.delegation || 'none',
    sessionToken,

    onEvent(event, browser) {
      browserRef = browser;
      if (event.action === 'session_attached') {
        memory.startSession();
        recentLines = [];
        // Sent synchronously: the client builds its session.update right after
        // this event, and needs the listen-only flag before doing so.
        browser.send(JSON.stringify({
          type: 'advisor.status',
          enabled: advisorEnabledAtBoot,
          persona: currentPersonaName,
          model: advisorModel,
        }));
        readActivePersona()
          .then(persona => {
            currentPersonaName = persona?.name || '';
            advisor.setSystemPrompt(advisorSystemPrompt(persona));
          })
          .catch(() => {});
        return;
      }
      if (event.action === 'input.transcript.done') {
        const text = event.data?.text;
        if (!text) return;
        pushRecent(text);
        if (advisorEnabledAtBoot) advisor.push(text);
        // Batched memory extraction; never blocks the audio path.
        memory.observe(text, recentLines.join('\n')).catch(() => {});
      }
    },

    routes: {
      '/api/summarize': async (req, res, {reject}) => {
        const json = (status, payload) => {
          res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(JSON.stringify(payload));
        };
        if (req.method !== 'POST') return reject(405);
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 800000) return reject(400, 'body too large');
        }
        let payload;
        try { payload = JSON.parse(body || '{}'); } catch { return reject(400, 'invalid json'); }
        const transcript = String(payload.transcript || '').trim();
        if (!transcript) return reject(400, 'empty transcript');
        if (!advisorKey) return reject(503, 'no model key');
        const persona = await readActivePersona();
        const rules = [
          '【复盘顾问】你旁听完了这段对话，全程没有插嘴。给用户四件事：',
          '1) 这场谈话真正发生了什么（一句，说局势）',
          '2) 对方真正想要什么（立场背后的利益）',
          '3) 你说错或漏掉的地方（引原话，指错误）',
          '4) 24 小时内做一件具体的事（不要写跟进）',
          '最后一节：值得记住的数字与事实（报价/成本/时间点/承诺，没有就写无）',
          '格式用 Markdown 二级标题。短句，不客套。',
        ].join('\n');
        const system = [persona?.prompt?.trim() || '', rules].filter(Boolean).join('\n\n');
        const digest = memory.digest(transcript.slice(-2000));
        const messages = [
          { role: 'system', content: digest ? system + '\n\n【你记得的关于他的事】\n' + digest : system },
          { role: 'user', content: '<谈话记录>\n' + transcript.slice(-40000) + '\n</谈话记录>' },
        ];
        try {
          const summary = await callLLM(messages, {max_tokens: 1600, temperature: 0.4});
          json(200, {summary, persona: persona?.name || ''});
        } catch (error) {
          reject(502, 'summarize failed: ' + error.message);
        }
      },

      '/api/memory': async (req, res, {reject}) => {
        const json = (status, payload) => {
          res.writeHead(status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(JSON.stringify(payload));
        };

        if (req.method === 'GET') {
          const data = memory.list();
          json(200, {...data, digest: memory.digest(recentLines.join(' ')), stats: memory.stats()});
          return;
        }

        if (req.method !== 'POST') return reject(405);

        let body = '';
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 100000) return reject(400, 'body too large');
        }
        let payload;
        try {
          payload = JSON.parse(body || '{}');
        } catch {
          return reject(400, 'invalid json');
        }

        if (payload.action === 'delete' && typeof payload.id === 'string') {
          const removed = await memory.removeFact(payload.id);
          return json(200, {ok: removed});
        }
        if (payload.action === 'pin' && typeof payload.id === 'string') {
          const ok = await memory.togglePin(payload.id);
          return json(200, {ok});
        }
        if (payload.action === 'remember' && typeof payload.text === 'string') {
          const entry = await memory.remember(payload.text);
          return json(200, {ok: !!entry, entry});
        }
        return reject(400, 'unknown action');
      },
    },

    onControl(message, browser) {
      browserRef = browser;
      if (message.type === 'advisor.mode') {
        advisorEnabledAtBoot = !!message.enabled;
        advisor.setEnabled(advisorEnabledAtBoot);
        advisor.reset();
        browser.send(JSON.stringify({type: 'advisor.status', enabled: advisorEnabledAtBoot, persona: currentPersonaName}));
        return true;
      }
      return false;
    },
  });
} catch (error) {
  console.error('START_FAILED: ' + error.message);
  process.exit(3);
}

console.log('Open ' + handle.url);
console.log('Advisor: ' + (advisorEnabledAtBoot ? 'on (' + (advisorConfig.model || 'deepseek-chat') + ')' : 'off (no ' + advisorKeyEnv + ')'));

const shutdown = async () => {
  advisor.close();
  try { await handle.close(); } catch {}
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
