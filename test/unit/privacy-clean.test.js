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

test('медіа: підрахунок доріжок, прямий stop(), clone() і зупинка за командою, чужий токен ігнорується', async () => {
  const events = [];
  const tracks = [];
  const makeTrack = (kind) => {
    const t = {
      kind, readyState: 'live',
      stop() { this.readyState = 'ended'; },
      clone() { return makeTrack(kind); },
      addEventListener(ev, fn) { this['on' + ev] = fn; },
    };
    tracks.push(t);
    return t;
  };
  const stream = (kind) => {
    const t = makeTrack(kind);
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
  const userStream = await root.navigator.mediaDevices.getUserMedia({});
  const dispStream = await root.navigator.mediaDevices.getDisplayMedia({});
  const last = events[events.length - 1].detail;
  assert.equal(last.audio, 1);
  assert.equal(last.display, 1);
  assert.equal(last.video, 0);
  assert.deepEqual(watch.acceptMediaEvent(last, 'tok'), { video: 0, audio: 1, display: 1 });
  assert.equal(watch.acceptMediaEvent(last, 'інший'), null);
  assert.equal(watch.acceptMediaEvent({ token: 'tok', video: 99 }, 'tok').video, 0);

  // Клонування й прямий stop() без події ended (поведінка W3C)
  const audioOrig = userStream.getTracks()[0];
  const audioClone = audioOrig.clone();
  assert.equal(events[events.length - 1].detail.audio, 2);
  audioOrig.stop();
  assert.equal(events[events.length - 1].detail.audio, 1);
  audioClone.stop();
  assert.equal(events[events.length - 1].detail.audio, 0);
  assert.equal(events[events.length - 1].detail.display, 1);

  // Клон екранної доріжки теж зупиняється командою halt
  dispStream.getTracks()[0].clone();
  assert.equal(events[events.length - 1].detail.display, 2);
  root.window.dispatchEvent(new root.CustomEvent('__w3ir_media_halt'));
  assert.ok(tracks.every(t => t.readyState === 'ended'));
  assert.equal(events[events.length - 1].detail.audio, 0);
  assert.equal(events[events.length - 1].detail.display, 0);
});

test('запис екрана: без згоди джерело не читається, без жесту, після навігації фрейма й у вікні ШІ — відмова', async () => {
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
  const frame = { webContents: {}, origin: 'https://bank.example', isDestroyed: () => false };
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

  // Якщо під час діалогу фрейм перейшов на інше походження — відмова
  const movedFrame = { webContents: {}, origin: 'https://bank.example', isDestroyed: () => false };
  deps.dialog.showMessageBox = async () => { movedFrame.origin = 'https://evil.example'; return { response: 0 }; };
  let moved = 'pending';
  await handler({ ...req, frame: movedFrame }, (s) => { moved = s; });
  assert.equal(moved, null);
  assert.equal(sources.length, 1);

  deps.dialog.showMessageBox = async () => ({ response: 0 });
  let gesture = 'pending';
  await handler({ ...req, userGesture: false }, (s) => { gesture = s; });
  assert.equal(gesture, null);
  assert.equal(sources.length, 1);

  ses.__w3irAgent = true;
  let agent = 'pending';
  await handler(req, (s) => { agent = s; });
  assert.equal(agent, null);
});

test('медіа: сума кадрів, hasActiveMedia і хост лише для http(s)', () => {
  const frames = new Map([[1, { video: 1, audio: 0, display: 0 }], [2, { video: 0, audio: 2, display: 1 }]]);
  assert.deepEqual(cap.sumFrames(frames), { video: 1, audio: 2, display: 1 });
  assert.equal(cap.hasActiveMedia({ mediaFrames: frames }), true);
  assert.equal(cap.hasActiveMedia({ mediaFrames: new Map() }), false);
  assert.equal(cap.hostOf('https://cam.example/path?x=1'), 'cam.example');
  assert.equal(cap.hostOf('w3ir://settings'), '');
  assert.equal(cap.hostOf('not a url'), '');
});

test('очищення: sessionList підключає існуючі на диску контейнери й очищує додаткові сховища', async () => {
  const mainSes = { name: 'main' };
  const finSes = { name: 'finance' };
  const ctx = {
    id: 'default',
    dir: '/ud',
    containerSessions: new Map(),
    getContainerSession(id) {
      if (id === 'finance') { this.containerSessions.set(id, finSes); return finSes; }
      return null;
    },
  };
  const fsMod = { existsSync: (p) => String(p).includes('container-default-finance') };
  const list = clean.sessionList(ctx, { incognito: false, ses: mainSes }, { fsMod });
  assert.deepEqual(list, [mainSes, finSes]);

  const calls = [];
  const fakeSes = {
    clearData: async (o) => calls.push(['clearData', o]),
    clearStorageData: async (o) => calls.push(['clearStorageData', o]),
    clearSharedDictionaryCache: async () => calls.push(['clearDict']),
    clearCache: async () => calls.push(['clearCache']),
    clearCodeCaches: async () => calls.push(['clearCode']),
  };
  await clean.clearSessionData(fakeSes, { cache: true, cookies: true });
  assert.ok(calls.some(([k, o]) => k === 'clearStorageData' && o.storages.includes('cachestorage')));
  assert.ok(calls.some(([k]) => k === 'clearDict'));
});

test('очищення: домени «залишити вхід», закріплені вкладки та автоочищення при виході', async () => {
  assert.deepEqual(
    clean.parseKeepDomains('github.com, https://mail.google.com/mail/u/0\n*.youtube.com; bad host!'),
    ['github.com', 'mail.google.com', 'youtube.com']
  );

  // Якщо вікна вже закриті під час виходу — беремо закріплені вкладки зі збереженої сесії
  const exitCtx = {
    id: 'default',
    dir: '/ud',
    windows: new Set(),
    sessionStore: {
      data: { windows: [{ urls: ['https://pinned.example/app', 'https://regular.example/'], pinned: [true, false] }] },
      save() { this.saved = true; },
    },
    cfg: () => ({
      clearKeepSites: 'mail.google.com',
      clearKeepPinned: true,
      cleanOnExit: true,
      cleanOnExitHistory: true,
      cleanOnExitDownloads: true,
      cleanOnExitCookies: true,
      cleanOnExitCache: false,
      startup: 'newtab',
    }),
    places: { cleared: null, clearSince(s) { this.cleared = s; return 3; } },
    downloads: { cleared: null, clearSince(s) { this.cleared = s; return 2; } },
    session: {
      cookies: {
        get: async () => [
          { domain: '.google.com' },
          { domain: 'accounts.google.com' },
          { domain: 'tracker.example' },
        ],
      },
      clearCalls: [],
      storageCalls: [],
      clearData: async function (o) { this.clearCalls.push(o); },
      clearStorageData: async function (o) { this.storageCalls.push(o); },
    },
  };
  const hosts = clean.effectiveKeepHosts(exitCtx);
  assert.deepEqual(hosts, ['mail.google.com', 'pinned.example']);

  const res = await clean.runExitClean(exitCtx, { fsMod: { existsSync: () => false } });
  assert.equal(res.ran, true);
  assert.equal(exitCtx.places.cleared, 0);
  assert.equal(exitCtx.downloads.cleared, 0);
  assert.deepEqual(exitCtx.sessionStore.data.windows, []);
  assert.equal(exitCtx.session.clearCalls.length, 1);
  const excl = exitCtx.session.clearCalls[0].excludeOrigins;
  assert.ok(excl.includes('https://accounts.google.com'));
  assert.ok(excl.includes('https://google.com'));
  assert.ok(excl.includes('https://pinned.example'));
  assert.ok(!excl.includes('https://tracker.example'));
  assert.deepEqual(exitCtx.session.storageCalls, [{ storages: ['shadercache'] }]);
});

test('privacy-clean: приватний суфікс не розширює виняток на чужі сайти', async () => {
  const keep = new Set(['alice.github.io']);
  const bases = new Set(['alice.github.io']);
  assert.equal(clean.hostMatchesKeep('alice.github.io', keep, bases), true);
  assert.equal(clean.hostMatchesKeep('mallory.github.io', keep, bases), false);
  const ses = {
    calls: [],
    cookies: { get: async () => [{ domain: '.mallory.github.io' }, { domain: 'alice.github.io' }] },
    clearData: async function (o) { this.calls.push(o); },
    clearStorageData: async () => {},
  };
  const excl = await clean.excludeOriginsForSession(ses, ['alice.github.io']);
  assert.ok(excl.includes('https://alice.github.io'));
  assert.ok(!excl.includes('https://github.io'));
  assert.ok(!excl.includes('https://mallory.github.io'));
  await clean.clearSessionData(ses, { cookies: true, keepHosts: ['alice.github.io'] });
  assert.equal(ses.calls[0].originMatchingMode, 'origin-in-all-contexts');
});
