'use strict';
// Локальні нотатки профілю. Не синхронізуються і не йдуть у мережу.
const crypto = require('crypto');

const MAX = { notes: 200, title: 200, text: 8000, url: 2000, query: 200 };
const BOXES = new Set(['notes', 'archive', 'trash']);
const SAFE_NOTE_URL = /^(https?|w3ir|ar|ipfs|ipns):\/\//i;

function clean(value, max) {
  return String(value == null ? '' : value).replace(/\u0000/g, '').slice(0, max);
}

function cleanUrl(value) {
  const u = clean(value, MAX.url).trim();
  return u && SAFE_NOTE_URL.test(u) ? u : '';
}

function viewOf(items, box, query) {
  const q = clean(query, MAX.query).trim().toLowerCase();
  return (Array.isArray(items) ? items : [])
    .filter((n) => n && n.box === box && (!q || `${n.title}\n${n.text}\n${n.url}`.toLowerCase().includes(q)))
    .sort((a, b) => b.updated - a.updated);
}

class Notes {
  constructor(store) {
    this.store = store;
    if (!this.store.data || !Array.isArray(this.store.data.items)) this.store.data = { items: [] };
  }

  items() { return this.store.data.items; }

  list(box, query) { return viewOf(this.items(), BOXES.has(box) ? box : 'notes', query); }

  apply(arg) {
    const op = arg && arg.op;
    const items = this.items();
    const fail = (error) => ({ ok: false, error });
    if (op === 'create' || op === 'update') {
      const title = clean(arg.title, MAX.title);
      const text = clean(arg.text, MAX.text);
      const url = cleanUrl(arg.url);
      if (!title && !text) return fail('Порожня нотатка.');
      if (op === 'create') {
        if (items.filter((n) => n.box !== 'trash').length >= MAX.notes) return fail('Забагато нотаток.');
        const now = Date.now();
        items.unshift({ id: crypto.randomUUID(), title, text, url, box: 'notes', created: now, updated: now });
      } else {
        const n = items.find((x) => x.id === arg.id);
        if (!n || n.box === 'trash') return fail('Нотатку не знайдено.');
        n.title = title;
        n.text = text;
        n.url = url;
        n.updated = Date.now();
      }
    } else if (op === 'move') {
      const n = items.find((x) => x.id === arg.id);
      if (!n || !BOXES.has(arg.box)) return fail('Нотатку не знайдено.');
      n.box = arg.box;
      n.updated = Date.now();
    } else if (op === 'purge') {
      const i = items.findIndex((x) => x.id === arg.id && x.box === 'trash');
      if (i < 0) return fail('Нотатку не знайдено.');
      items.splice(i, 1);
    } else if (op === 'emptyTrash') {
      this.store.data.items = items.filter((n) => n.box !== 'trash');
    } else return fail('Невідома дія.');
    this.store.save();
    return { ok: true };
  }
}

module.exports = { Notes, viewOf, MAX, BOXES };
