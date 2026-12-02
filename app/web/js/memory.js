// Memory drawer: show, pin and delete what the assistant has learned.

const API = '/api/memory';

export function mountMemoryUI({ button } = {}) {
  const drawer = document.querySelector('#drawer-memory');
  if (!drawer) return null;

  const $ = id => drawer.querySelector('#' + id);
  const listEl = $('memory-list');
  const emptyEl = $('memory-empty');
  const statsEl = $('memory-stats');
  const sessionListEl = $('memory-sessions');
  const sessionEmptyEl = $('memory-sessions-empty');
  const inputEl = $('memory-input');
  const addButton = $('memory-add');
  const noticeEl = $('memory-notice');

  let data = {facts: [], sessions: [], stats: {facts: 0, sessions: 0}};

  const notify = text => {
    if (!noticeEl) return;
    noticeEl.textContent = text || '';
    noticeEl.hidden = !text;
  };

  async function refresh() {
    try {
      const response = await fetch(API, {cache: 'no-store'});
      if (!response.ok) throw Error('HTTP ' + response.status);
      data = await response.json();
    } catch (error) {
      notify('读取记忆失败：' + error.message);
      return;
    }
    render();
  }

  async function post(payload) {
    const response = await fetch(API, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(payload),
    });
    if (!response.ok) throw Error((await response.text()) || ('HTTP ' + response.status));
  }

  function render() {
    listEl.textContent = '';
    const facts = Array.isArray(data.facts) ? data.facts : [];

    for (const fact of facts) {
      const item = document.createElement('li');
      item.className = 'memory-item';
      if (fact.pinned) item.classList.add('is-pinned');

      const body = document.createElement('p');
      body.className = 'memory-text';
      body.textContent = fact.text;
      item.appendChild(body);

      const actions = document.createElement('div');
      actions.className = 'memory-actions';

      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'memory-mini';
      pin.textContent = fact.pinned ? '取消置顶' : '置顶';
      pin.addEventListener('click', async () => {
        try { await post({action: 'pin', id: fact.id}); await refresh(); notify(''); }
        catch (error) { notify('操作失败：' + error.message); }
      });
      actions.appendChild(pin);

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'memory-mini danger';
      remove.textContent = '删除';
      remove.addEventListener('click', async () => {
        if (!confirm('删除这条记忆？')) return;
        try { await post({action: 'delete', id: fact.id}); await refresh(); notify(''); }
        catch (error) { notify('删除失败：' + error.message); }
      });
      actions.appendChild(remove);

      item.appendChild(actions);
      listEl.appendChild(item);
    }

    if (emptyEl) emptyEl.hidden = facts.length > 0;
    if (statsEl) statsEl.textContent = `${facts.length} 条事实 · ${(data.sessions || []).length} 段对话`;

    if (sessionListEl) {
      sessionListEl.textContent = '';
      const sessions = (Array.isArray(data.sessions) ? data.sessions : []).slice(0, 10);
      for (const session of sessions) {
        const li = document.createElement('li');
        li.className = 'memory-session';
        const when = new Date(session.updatedAt || session.startedAt || Date.now());
        const label = document.createElement('span');
        label.className = 'memory-session-date';
        label.textContent = when.toLocaleDateString('zh-CN', {month: '2-digit', day: '2-digit'});
        const text = document.createElement('span');
        text.textContent = session.summary;
        li.appendChild(label);
        li.appendChild(text);
        sessionListEl.appendChild(li);
      }
      if (sessionEmptyEl) sessionEmptyEl.hidden = sessions.length > 0;
    }
  }

  addButton?.addEventListener('click', async () => {
    const text = (inputEl?.value || '').trim();
    if (!text) return notify('写点什么再添加。');
    try {
      await post({action: 'remember', text});
      if (inputEl) inputEl.value = '';
      await refresh();
      notify('已记住。');
    } catch (error) {
      notify('添加失败：' + error.message);
    }
  });

  button?.addEventListener('click', () => { refresh(); notify(''); });

  return {refresh};
}
