// Advisor panel: shows suggestions from the server-side advisor engine
// and owns the "listen-only" toggle.

export function mountAdvisorUI({ onModeChange, onSync } = {}) {
  const panel = document.querySelector('#advisor-panel');
  if (!panel) return null;

  const listEl = panel.querySelector('#advisor-list');
  const emptyEl = panel.querySelector('#advisor-empty');
  const toggleEl = panel.querySelector('#advisor-toggle');
  const voiceEl = panel.querySelector('#advisor-voice');
  const metaEl = panel.querySelector('#advisor-meta');
  const openBtn = document.querySelector('#btn-advisor');
  const closeBtn = panel.querySelector('#btn-close-advisor');

  let enabled = false;
  let voice = true;
  let model = '';

  try {
    if (localStorage.getItem('mosslive.advisorVoice') === 'off') voice = false;
  } catch {}

  // Local speech synthesis: the advice gets its own voice without waking MOSS.
  function pickVoice() {
    const synth = window.speechSynthesis;
    if (!synth || typeof synth.getVoices !== 'function') return null;
    const voices = synth.getVoices() || [];
    if (!voices.length) return null;
    return (
      voices.find(v => /zh[-_]CN/i.test(v.lang) && /xiaoxiao|huihui|yaoyao|kangkang|tingting/i.test(v.name)) ||
      voices.find(v => /zh[-_]CN/i.test(v.lang)) ||
      voices.find(v => /^zh/i.test(v.lang)) ||
      null
    );
  }

  function speak(text) {
    if (!text) return false;
    const synth = window.speechSynthesis;
    if (!synth) return false;
    try {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'zh-CN';
      utterance.rate = 1.05;
      utterance.pitch = 1;
      const chosen = pickVoice();
      if (chosen) utterance.voice = chosen;
      // Newest advice matters most; drop anything still queued.
      synth.cancel();
      synth.speak(utterance);
      return true;
    } catch {
      return false;
    }
  }

  const setMeta = text => {
    if (metaEl) metaEl.textContent = text || '';
  };

  const refreshMeta = () => {
    if (!enabled) return setMeta('未开启');
    setMeta('正在旁听' + (model ? ' · ' + model : '') + ' · ' + (voice ? '值得时念给你听' : '只在屏幕上显示'));
  };

  const open = () => {
    panel.removeAttribute('hidden');
    panel.classList.add('open');
    openBtn?.classList.remove('has-news');
    emptyEl.hidden = listEl.children.length > 0;
  };

  const close = () => {
    panel.setAttribute('hidden', '');
    panel.classList.remove('open');
  };

  function add(text, persona) {
    const item = document.createElement('li');
    item.className = 'advisor-item';

    const head = document.createElement('div');
    head.className = 'advisor-item-head';

    const time = document.createElement('span');
    time.className = 'advisor-time';
    time.textContent = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    head.appendChild(time);

    if (persona) {
      const who = document.createElement('span');
      who.className = 'advisor-who';
      who.textContent = persona;
      head.appendChild(who);
    }

    const body = document.createElement('p');
    body.className = 'advisor-text';
    body.textContent = text;

    item.appendChild(head);
    item.appendChild(body);
    listEl.prepend(item);

    while (listEl.children.length > 60) listEl.lastElementChild.remove();
    emptyEl.hidden = true;

    if (panel.hasAttribute('hidden')) openBtn?.classList.add('has-news');

    // Speak only the advice, and only when the user asked for it.
    if (enabled && voice) speak(text);
  }

  function applyEnabled(value) {
    enabled = !!value;
    if (toggleEl) toggleEl.checked = enabled;
    panel.classList.toggle('is-listening', enabled);
    refreshMeta();
    onSync?.(enabled);
  }

  toggleEl?.addEventListener('change', () => {
    applyEnabled(toggleEl.checked);
    onModeChange?.(enabled);
  });

  if (voiceEl) {
    voiceEl.checked = voice;
    voiceEl.addEventListener('change', () => {
      voice = voiceEl.checked;
      try { localStorage.setItem('mosslive.advisorVoice', voice ? 'on' : 'off'); } catch {}
      if (!voice) window.speechSynthesis?.cancel();
      refreshMeta();
    });
  }

  // Voices may load after first paint.
  window.speechSynthesis?.addEventListener?.('voiceschanged', () => {});

  panel.querySelector('#advisor-test')?.addEventListener('click', () => {
    if (!speak('这是一条示例建议：先复述对方在意的点，再表达你的看法。')) {
      setMeta('这台浏览器没有可用的语音合成');
    }
  });

  openBtn?.addEventListener('click', open);
  closeBtn?.addEventListener('click', close);

  if (emptyEl) emptyEl.hidden = false;
  applyEnabled(false);

  return {
    add,
    speak,
    isVoiceOn: () => voice,
    status(status) {
      if (typeof status.model === 'string') model = status.model;
      if (typeof status.enabled === 'boolean') applyEnabled(status.enabled);
      refreshMeta();
    },
    error(message) {
      const item = document.createElement('li');
      item.className = 'advisor-item advisor-item-error';
      const body = document.createElement('p');
      body.className = 'advisor-text';
      body.textContent = '建议引擎出错：' + message;
      item.appendChild(body);
      listEl.prepend(item);
    },
    isEnabled: () => enabled,
    open,
  };
}
