'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const clean = require(path.join(__dirname, '..', '..', 'src', 'privacy-clean.js'));
const watch = require(path.join(__dirname, '..', '..', 'src', 'media-watch.js'));
const cap = require(path.join(__dirname, '..', '..', 'src', 'media-capture.js'));

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);

test('очіщення: період відраховується від поточного часу, невідомий період відхиляється', () => {
  assert.equal(clean.sinceFor('all', NOW), 0);
  assert.equal(clean.sinceFor('hour', NOW), NOW - 3600000);
  assert.equal(clean.sinceFor('day', NOW), NOW - 86400000);
  assert.equal(clean.sinceFor('week', NOW), NOW - 7 * 86400000);
  assert.equal(clean.sinceFor('month', NOW), NOW - 28 * 86400000);
  assert.equal(clean.sinceFor('year', NOW), null);
  assert.equal(clean.sinceFor('', NOW), null);
});

test('очіщення: список завантажень за період не чіпає живі й старі записи', () => {
  const rows = [
    { id: 'old', start: NOW - 10 * 86400000 },
    { id: 'new', start: NOW - 1000 },
    { id: 'live', start: NOW - 1000 },
  ];
  const hour = clean.keptDownloads(rows, ['live'], clean.sinceFor('hour', NOW));
  assert.deepEqual(hour.map(d => d.id), ['old', 'live']);
  const all = clean.keptDownloads(rows, new Set(['live']), 0);
  assert.deepEqual(all.map(d => d.id), ['live']);
  assert.deepEqual(clean.keptDownloads(null, [], 0), []);
});

test('очіщення: підказка про кеш лише від 200 МБ', () => {
  assert.equal(clean.cacheNudge(clean.CACHE_NUDGE_BYTES - 1), false);
  assert.equal(clean.cacheNudge(clean.CACHE_NUDGE_BYTES), true);
  assert.equal(clean.cacheNudge('ні'), false);
});

test('медіа: підрахунок доріжок і зупинка за командою, чужий токен ігнорується', async () => {
  const events = [];
  const tracks = [];
  const stream = (kind) => {
    const t = {
      kind, readyState: 'live',
      stop() { this.readyState = 'ended'; },
      addEventListener(ev, fn) { this['on' + ev] = fn; },
    };
    tracks.push(t);
    return { getTracks: () => [t] };
  };
  const root = {
    CustomEvent: class CustomEvent {
      constructor(type, init) { this.type = type; this.detail = init && init.detail; }
    },
    window: {
      listeners: {},
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      dispatchEvent(ev) {
        events.push(ev);
        for (const fn of this.listeners[ev.type] || []) fn(ev);
      },
    },
    navigator: {
      mediaDevices: {
        getUserMedia() { return Promise.resolve(stream('audio')); },
        getDisplayMedia() { return Promise.resolve(stream('video')); },
      },
    },
  };
  watch.installMediaWatch('tok', root);
  await root.navigator.mediaDevices.getUserMedia({});
  await root.navigator.mediaDevices.getDisplayMedia({});
  const last = events[events.length - 1].detail;
  assert.equal(last.audio, 1);
  assert.equal(last.display, 1);
  assert.equal(last.video, 0);
  assert.deepEqual(watch.acceptMediaEvent(last, 'tok'), { video: 0, audio: 1, display: 1 });
  assert.equal(watch.acceptMediaEvent(last, 'інший'), null);
  assert.equal(watch.acceptMediaEvent({ token: 'tok', video: 99 }, 'tok').video, 0);
  root.window.dispatchEvent(new root.CustomEvent('__w3ir_media_halt'));
  assert.ok(tracks.every(t => t.readyState === 'ended'));
  assert.equal(events[events.length - 1].detail.audio, 0);
  assert.equal(events[events.length - 1].detail.display, 0);
});

test('запис екрана: без згоди джерело не читається, без жесту й у вікні ШІ — відмова', async () => {
  const sources = [];
  let handler;
  const ses = {
    __w3irAgent: false,
    setDisplayMediaRequestHandler(fn) { handler = fn; },
  };
  const deps = {
    dialog: { showMessageBox: async () => ({ response: 1 }) },
    BrowserWindow: { fromWebContents: () => ({ id: 1 }) },
    desktopCapturer: { getSources: async () => { sources.push(1); return [{ id: 'screen:0', name: 'Screen' }]; } },
    tr: (s) => s,
  };
  watch.attachDisplayCapture(ses, deps);
  const frame = { webContents: {} };
  const req = { frame, securityOrigin: 'https://bank.example', videoRequested: true, audioRequested: false, userGesture: true };
  let granted = 'pending';
  await handler(req, (s) => { granted = s; });
  assert.equal(granted, null);
  assert.equal(sources.length, 0);

  deps.dialog.showMessageBox = async () => ({ response: 0 });
  let ok = null;
  await handler(req, (s) => { ok = s; });
  assert.equal(ok.video.id, 'screen:0');
  assert.equal(sources.length, 1);

  let gesture = 'pending';
  await handler({ ...req, userGesture: false }, (s) => { gesture = s; });
  assert.equal(gesture, null);
  assert.equal(sources.length, 1);

  ses.__w3irAgent = true;
  let agent = 'pending';
  await handler(req, (s) => { agent = s; });
  assert.equal(agent, null);
});

test('медіа: сума кадрів і хост лише для http(s)', () => {
  const frames = new Map([[1, { video: 1, audio: 0, display: 0 }], [2, { video: 0, audio: 2, display: 1 }]]);
  assert.deepEqual(cap.sumFrames(frames), { video: 1, audio: 2, display: 1 });
  assert.equal(cap.hostOf('https://cam.example/path?x=1'), 'cam.example');
  assert.equal(cap.hostOf('w3ir://settings'), '');
  assert.equal(cap.hostOf('not a url'), '');
});
