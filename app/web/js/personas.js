// Persona store and drawer content.
// Data lives on the server in data/personas.json so it survives browser changes
// and can be reused by the phone app later.
// Opening/closing the drawer is owned by product-view.js; this module only
// fills its contents and keeps the store in sync.

const API = '/api/personas';
const PROMPT_MAX = 16000;
const NAME_MAX = 60;

function newId() {
  return 'p_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

// Lets the live session pick up a persona change without starting over.
function emitPersonaChange() {
  window.dispatchEvent(new CustomEvent('mosslive:personachange'));
}

export class Store {
  constructor() {
    this.personas = [];
    this.active = null;
    this.loaded = false;
    this.error = null;
    this.onChange = () => {};
  }

  async load() {
    try {
      const response = await fetch(API, { cache: 'no-store' });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const data = await response.json();
      this.personas = Array.isArray(data.personas) ? data.personas : [];
      this.active = typeof data.active === 'string' ? data.active : (this.personas[0]?.id ?? null);
      if (this.active && !this.personas.some(p => p.id === this.active)) this.active = this.personas[0]?.id ?? null;
      this.error = null;
    } catch (error) {
      this.personas = [];
      this.active = null;
      this.error = error.message;
    }
    this.loaded = true;
    this.onChange();
    return this;
  }

  async persist() {
    const response = await fetch(API, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personas: this.personas, active: this.active }),
    });
    if (!response.ok) throw Error((await response.text()) || ('HTTP ' + response.status));
    this.onChange();
  }

  current() {
    return this.personas.find(p => p.id === this.active) || null;
  }

  setActive(id) {
    if (!this.personas.some(p => p.id === id)) return;
    this.active = id;
    this.persist().catch(error => console.error(error));
    emitPersonaChange();
  }

  upsert(persona) {
    const index = this.personas.findIndex(p => p.id === persona.id);
    if (index >= 0) this.personas[index] = persona;
    else this.personas.push(persona);
  }

  remove(id) {
    this.personas = this.personas.filter(p => p.id !== id);
    if (this.active === id) this.active = this.personas[0]?.id ?? null;
  }

  // Instructions injected into the voice session.
  instructions() {
    const persona = this.current();
    if (!persona) return '';
    return persona.prompt || '';
  }

  // Optional structured persona field accepted by session.update.
  personaPayload() {
    const persona = this.current();
    if (!persona || !persona.prompt) return null;
    return { name: persona.name, prompt: persona.prompt };
  }
}

export const store = new Store();

// ---------- drawer contents ----------

export function mountPersonaUI({ button } = {}) {
  const drawer = document.querySelector('#drawer-personas');
  if (!drawer) return;

  const $ = id => drawer.querySelector('#' + id);
  const listEl = $('persona-list');
  const emptyEl = $('persona-empty');
  const addButton = $('persona-add');
  const nameEl = $('persona-name');
  const promptEl = $('persona-prompt');
  const countEl = $('persona-count');
  const saveButton = $('persona-save');
  const deleteButton = $('persona-delete');
  const noticeEl = $('persona-notice');
  const cancelButton = $('persona-cancel');

  let editingId = null;

  function notify(text) {
    if (!noticeEl) return;
    noticeEl.textContent = text || '';
    noticeEl.hidden = !text;
  }

  function updateCount() {
    if (!countEl || !promptEl) return;
    const used = Array.from(promptEl.value).length;
    countEl.textContent = used + ' / ' + PROMPT_MAX;
    countEl.classList.toggle('over', used > PROMPT_MAX);
  }

  function render() {
    if (!listEl) return;
    listEl.textContent = '';
    const current = store.current();

    for (const persona of store.personas) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'persona-item';
      if (persona.id === current?.id) item.classList.add('active');

      const name = document.createElement('span');
      name.className = 'persona-item-name';
      name.textContent = persona.name;
      if (persona.id === current?.id) {
        const badge = document.createElement('span');
        badge.className = 'persona-item-badge';
        badge.textContent = '使用中';
        name.appendChild(badge);
      }
      item.appendChild(name);

      const meta = document.createElement('span');
      meta.className = 'persona-item-meta';
      const chars = Array.from(persona.prompt || '').length;
      meta.textContent = chars + ' 字';
      item.appendChild(meta);

      item.addEventListener('click', () => {
        store.setActive(persona.id);
        editingId = persona.id;
        notify('');
        render();
      });
      listEl.appendChild(item);
    }

    if (emptyEl) emptyEl.hidden = store.personas.length > 0;

    // Show the form for the persona being edited, not necessarily the active one.
    // This preserves editingId after save(), so new personas stay visible after creation.
    const editing = store.personas.find(p => p.id === editingId) || current;
    editingId = editing?.id ?? null;
    nameEl.value = editing?.name ?? '';
    promptEl.value = editing?.prompt ?? '';
    if (deleteButton) deleteButton.disabled = !editing;
    updateCount();
  }

  function startNew() {
    editingId = newId();
    nameEl.value = '';
    promptEl.value = '';
    updateCount();
    notify('新人物：先写名称和思想设定，再点保存。');
    nameEl.focus();
  }

  async function save() {
    const name = nameEl.value.trim();
    const prompt = promptEl.value;
    if (!name) return notify('名称不能为空。');
    if (Array.from(name).length > NAME_MAX) return notify('名称过长（上限 ' + NAME_MAX + ' 字）。');
    if (Array.from(prompt).length > PROMPT_MAX) return notify('思想设定超过 ' + PROMPT_MAX + ' 字上限。');

    const id = editingId || newId();
    store.upsert({ id, name, prompt, updatedAt: Date.now() });
    if (!store.active) store.active = id;
    try {
      await store.persist();
      if (store.active === id) emitPersonaChange();
      notify('已保存。对话进行中切换人物会立即生效。');
      render();
    } catch (error) {
      notify('保存失败：' + error.message);
    }
  }

  async function remove() {
    const target = store.personas.find(p => p.id === editingId);
    if (!target) return;
    if (!confirm('删除人物「' + target.name + '」？')) return;
    store.remove(target.id);
    try {
      await store.persist();
      notify('已删除。');
      render();
    } catch (error) {
      notify('删除失败：' + error.message);
    }
  }

  button?.addEventListener('click', render);
  addButton?.addEventListener('click', startNew);
  saveButton?.addEventListener('click', save);
  deleteButton?.addEventListener('click', remove);
  cancelButton?.addEventListener('click', () => { render(); notify(''); });
  promptEl?.addEventListener('input', updateCount);

  store.onChange = () => {
    if (drawer.classList.contains('is-open')) render();
  };

  render();
}
