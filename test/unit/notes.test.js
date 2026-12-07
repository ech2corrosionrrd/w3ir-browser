'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Notes } = require('../../src/notes');

function mem() {
  return { data: { items: [] }, save() { this.saved = true; } };
}

test('нотатки: створення, пошук, архів і смітник', () => {
  const store = mem();
  const notes = new Notes(store);
  assert.equal(notes.apply({ op: 'create', title: '', text: '' }).ok, false);
  assert.equal(notes.apply({ op: 'create', title: 'Банк', text: 'код домофона', url: 'https://bank.example/pay' }).ok, true);
  assert.equal(notes.apply({ op: 'nope' }).ok, false);
  const id = notes.items()[0].id;
  assert.equal(notes.items()[0].url, 'https://bank.example/pay');
  assert.equal(notes.apply({ op: 'update', id, title: 'Банк', text: 'код домофона', url: 'javascript:alert(1)' }).ok, true);
  assert.equal(notes.items()[0].url, '');
  assert.equal(notes.apply({ op: 'update', id, title: 'Банк', text: 'код домофона', url: 'file:///C:/secret.txt' }).ok, true);
  assert.equal(notes.items()[0].url, '');
  assert.equal(notes.apply({ op: 'update', id, title: 'Банк', text: 'код домофона', url: 'https://bank.example/pay' }).ok, true);
  assert.equal(notes.list('notes', 'домофон').length, 1);
  assert.equal(notes.list('notes', 'немає').length, 0);
  assert.equal(notes.list('notes', 'bank.example').length, 1);
  assert.equal(notes.apply({ op: 'update', id, title: 'Банк', text: 'новий код', url: '' }).ok, true);
  assert.equal(notes.items()[0].text, 'новий код');
  assert.equal(notes.apply({ op: 'move', id, box: 'archive' }).ok, true);
  assert.equal(notes.list('notes').length, 0);
  assert.equal(notes.list('archive').length, 1);
  assert.equal(notes.apply({ op: 'update', id, title: 'x', text: 'y' }).ok, true);
  assert.equal(notes.apply({ op: 'move', id, box: 'trash' }).ok, true);
  assert.equal(notes.apply({ op: 'update', id, title: 'x', text: 'y' }).ok, false);
  assert.equal(notes.apply({ op: 'purge', id }).ok, true);
  assert.equal(notes.items().length, 0);
  notes.apply({ op: 'create', title: 'А', text: 'б' });
  const id2 = notes.items()[0].id;
  notes.apply({ op: 'move', id: id2, box: 'trash' });
  assert.equal(notes.apply({ op: 'emptyTrash' }).ok, true);
  assert.equal(notes.items().length, 0);
  assert.equal(store.saved, true);
});
