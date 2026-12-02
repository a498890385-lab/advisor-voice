// Advisor engine: turns the live transcript into occasional suggestions.
// Runs on the server so the model key never reaches the browser.

const NONE = 'NONE';

export function createAdvisor({
  baseUrl = 'https://api.deepseek.com',
  apiKey,
  model = 'deepseek-chat',
  systemPrompt: initialSystemPrompt = '',
  minIntervalMs = 12000,
  settleMs = 1500,
  maxChars = 3000,
  memoryProvider = null,
  onSuggestion,
  onError,
  fetchImpl = fetch,
}) {
  const lines = [];
  let systemPrompt = initialSystemPrompt;
  let timer = null;
  let lastCallAt = 0;
  let inFlight = false;
  let closed = false;
  let enabled = true;

  const endpoint = baseUrl.replace(/\/+$/, '') + '/chat/completions';

  function contextText() {
    let text = lines.join('\n');
    if (text.length > maxChars) text = '…' + text.slice(-maxChars);
    return text;
  }

  function trim() {
    while (lines.length > 1 && lines.join('\n').length > maxChars * 1.6) lines.shift();
  }

  function schedule() {
    if (closed || !enabled) return;
    clearTimeout(timer);
    timer = setTimeout(run, settleMs);
  }

  async function run() {
    if (closed || !enabled || inFlight) return;
    if (lines.length === 0) return;
    const wait = minIntervalMs - (Date.now() - lastCallAt);
    if (wait > 0) {
      timer = setTimeout(run, wait);
      return;
    }
    inFlight = true;
    lastCallAt = Date.now();
    try {
      let memory = '';
      try {
        memory = memoryProvider ? (memoryProvider(contextText()) || '') : '';
      } catch {}

      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            {
              role: 'user',
              content:
                (memory ? '【你可能记得的背景】\n' + memory + '\n\n' : '') +
                '以下是现场对话的实时转写（可能有识别误差）：\n\n' +
                contextText() +
                '\n\n---\n按上面的规则判断：此刻值得提醒吗？' +
                '值得就只输出建议本身（不超过 60 个汉字，直接可执行，不要解释、不要加标题）；' +
                '不值得就只输出 ' + NONE + '。',
            },
          ],
          max_tokens: 200,
          temperature: 0.6,
          stream: false,
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        throw Error('HTTP ' + response.status + ' ' + detail);
      }
      const data = await response.json();
      const text = (data.choices?.[0]?.message?.content || '').trim();
      if (text && text.toUpperCase() !== NONE) onSuggestion?.(text);
    } catch (error) {
      onError?.(error);
    } finally {
      inFlight = false;
    }
  }

  return {
    // Feed one finished utterance from the live transcript.
    push(text) {
      const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
      if (!clean) return;
      lines.push('· ' + clean);
      trim();
      schedule();
    },
    setEnabled(value) {
      enabled = !!value;
      if (!enabled) clearTimeout(timer);
      else schedule();
    },
    setSystemPrompt(text) {
      systemPrompt = String(text || '');
    },
    isEnabled() {
      return enabled;
    },
    reset() {
      lines.length = 0;
      clearTimeout(timer);
      lastCallAt = 0;
    },
    close() {
      closed = true;
      clearTimeout(timer);
    },
  };
}
