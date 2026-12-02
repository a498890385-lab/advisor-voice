// Long-term memory: durable facts about the user's world, plus per-session
// summaries. Facts are extracted from the live transcript by the advisor model
// and retrieved by bigram overlap (works for Chinese without a tokenizer).

import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname} from 'node:path';
import {randomBytes} from 'node:crypto';

const MAX_FACTS = 400;
const MAX_SESSIONS = 120;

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

// Overlap relative to the shorter side: "same idea, different length" still matches.
function similarity(a, b) {
  if (!a.size || !b.size) return 0;
  let hit = 0;
  for (const gram of a) if (b.has(gram)) hit++;
  return hit / Math.min(a.size, b.size);
}

const newId = prefix => prefix + '_' + randomBytes(6).toString('hex');

const EXTRACT_SYSTEM = [
  '你是一个记忆整理器。从对话转写中提取值得长期记住的信息。',
  '',
  '【值得记】',
  '- 关于用户本人的稳定事实：身份、职业、在做的项目、目标、长期偏好；',
  '- 用户身边的人物：对方是谁、什么关系、什么性格、在意什么；',
  '- 反复出现或带结论性的事件：某次谈判的分歧点、某个承诺、某个决定。',
  '',
  '【不要记】',
  '- 一次性的寒暄、天气、无关紧要的闲聊；',
  '- 已经记录过、这次没有新增信息的重复内容；',
  '- 你的推测。只记对话里明确说出来的。',
  '',
  '【输出】只输出一个 JSON 对象，不要任何解释、不要代码块：',
  '{"facts":["一句话一条，最多 3 条"],"summary":"用一句话概括这段对话到目前为止在谈什么"}',
  '没有可记的事实就把 facts 设为空数组。',
].join('\n');

export function createMemoryStore({filePath, callLLM}) {
  let facts = [];
  let sessions = [];
  let currentSessionId = null;
  let sinceExtract = 0;
  let busy = false;
  let dirty = false;

  async function load() {
    try {
      const data = JSON.parse(await readFile(filePath, 'utf8'));
      facts = Array.isArray(data.facts) ? data.facts : [];
      sessions = Array.isArray(data.sessions) ? data.sessions : [];
    } catch {
      facts = [];
      sessions = [];
    }
    return {facts: facts.length, sessions: sessions.length};
  }

  async function save() {
    dirty = false;
    try {
      await mkdir(dirname(filePath), {recursive: true});
      await writeFile(filePath, JSON.stringify({facts, sessions}, null, 2) + '\n', {mode: 0o600});
    } catch (error) {
      dirty = true;
      throw error;
    }
  }

  function startSession() {
    currentSessionId = newId('s');
    sinceExtract = 0;
    return currentSessionId;
  }

  function addFact(text, source) {
    const clean = String(text || '').trim().replace(/\s+/g, ' ');
    if (!clean) return null;
    const grams = bigrams(clean);
    // Skip near-duplicates of something already stored.
    for (const fact of facts) {
      if (similarity(grams, bigrams(fact.text)) >= 0.7) return null;
    }
    const entry = {id: newId('m'), text: clean, createdAt: Date.now(), source: source || '', pinned: false};
    facts.push(entry);
    while (facts.length > MAX_FACTS) {
      const index = facts.findIndex(f => !f.pinned);
      facts.splice(index >= 0 ? index : 0, 1);
    }
    return entry;
  }

  function upsertSession(summary) {
    const clean = String(summary || '').trim();
    if (!clean) return;
    const existing = sessions.find(s => s.id === currentSessionId);
    if (existing) {
      existing.summary = clean;
      existing.updatedAt = Date.now();
    } else {
      sessions.push({
        id: currentSessionId || newId('s'),
        startedAt: Date.now(),
        updatedAt: Date.now(),
        summary: clean,
      });
      while (sessions.length > MAX_SESSIONS) sessions.shift();
    }
  }

  // Rank facts against the current conversation and render a compact digest.
  function digest(query, {maxChars = 2200, limit = 16} = {}) {
    const queryGrams = bigrams(query || '');
    const scored = facts.map(fact => ({
      fact,
      score: (fact.pinned ? 1 : 0) + similarity(queryGrams, bigrams(fact.text)),
    }));
    scored.sort((a, b) => b.score - a.score || (b.fact.createdAt || 0) - (a.fact.createdAt || 0));

    const picked = [];
    let used = 0;
    for (const item of scored.slice(0, limit)) {
      const line = '- ' + item.fact.text;
      if (used + line.length > maxChars) break;
      picked.push(line);
      used += line.length + 1;
    }

    const recentSessions = sessions
      .slice(-6)
      .reverse()
      .map(s => {
        const when = new Date(s.updatedAt || s.startedAt || Date.now());
        const label = when.toLocaleDateString('zh-CN', {month: '2-digit', day: '2-digit'});
        return '- ' + label + '：' + s.summary;
      });

    const parts = [];
    if (picked.length) parts.push('【你记得的事实】\n' + picked.join('\n'));
    if (recentSessions.length) parts.push('【以往对话】\n' + recentSessions.join('\n'));
    return parts.join('\n\n');
  }

  async function extract(turnText) {
    if (busy || !turnText) return null;
    busy = true;
    try {
      const raw = await callLLM(
        [
          {role: 'system', content: EXTRACT_SYSTEM},
          {role: 'user', content: '对话转写：\n' + turnText.slice(-2500)},
        ],
        {max_tokens: 400, temperature: 0.2},
      );
      const match = raw.match(/\{[\s\S]*\}/);
      if (!match) return null;
      const parsed = JSON.parse(match[0]);
      let added = 0;
      for (const text of Array.isArray(parsed.facts) ? parsed.facts.slice(0, 3) : []) {
        if (addFact(text, currentSessionId ? 'session ' + currentSessionId.slice(0, 8) : '')) added++;
      }
      if (typeof parsed.summary === 'string') upsertSession(parsed.summary);
      if (added || parsed.summary) await save();
      return {added, summary: parsed.summary || ''};
    } catch {
      return null;
    } finally {
      busy = false;
    }
  }

  return {
    load,
    startSession,
    digest,
    // Feed every finished utterance; extraction runs in batches.
    observe(text, recentContext) {
      sinceExtract++;
      if (sinceExtract < 12) return null;
      sinceExtract = 0;
      return extract(recentContext || text);
    },
    async remember(text) {
      const entry = addFact(text, 'manual');
      if (entry) await save();
      return entry;
    },
    list() {
      return {
        facts: [...facts].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)),
        sessions: [...sessions].reverse(),
      };
    },
    async removeFact(id) {
      const before = facts.length;
      facts = facts.filter(f => f.id !== id);
      if (facts.length !== before) await save();
      return facts.length !== before;
    },
    async togglePin(id) {
      const fact = facts.find(f => f.id === id);
      if (!fact) return false;
      fact.pinned = !fact.pinned;
      await save();
      return true;
    },
    stats() {
      return {facts: facts.length, sessions: sessions.length, dirty};
    },
  };
}
