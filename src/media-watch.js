'use strict';
// Обгортка getUserMedia / getDisplayMedia для основного світу сторінки.
// Функція серіалізується в сторінку (executeInMainWorld), тож не замикає нічого, крім аргумента-токена.
// Подія без того самого токена ігнорується: сторінка не може сама загасити індикатор.

function clampCount(n) {
  n = Number(n);
  return Number.isInteger(n) && n > 0 && n <= 32 ? n : 0;
}

function acceptMediaEvent(detail, token) {
  if (!detail || typeof detail !== 'object' || token == null || detail.token !== token) return null;
  return { video: clampCount(detail.video), audio: clampCount(detail.audio), display: clampCount(detail.display) };
}

function installMediaWatch(token, root) {
  if (!root) root = globalThis;
  const md = root.navigator && root.navigator.mediaDevices;
  if (!md || token == null) return;
  const tracks = new Set();
  const displayTracks = new WeakSet();
  let halting = false;
  const recount = () => {
    let video = 0;
    let audio = 0;
    let display = 0;
    for (const t of tracks) {
      if (!t || t.readyState === 'ended') { tracks.delete(t); continue; }
      if (displayTracks.has(t)) display++;
      else if (t.kind === 'audio') audio++;
      else video++;
    }
    root.window.dispatchEvent(new root.CustomEvent('__w3ir_media', { detail: { token, video, audio, display } }));
  };
  const proto = root.MediaStreamTrack && root.MediaStreamTrack.prototype;
  const patchStopClone = (target, onInstance) => {
    if (!target) return false;
    const origStop = target.stop;
    if (typeof origStop === 'function') {
      target.stop = function () {
        const had = tracks.has(this);
        const r = origStop.apply(this, arguments);
        if (had && !halting) recount();
        return r;
      };
    }
    const origClone = target.clone;
    if (typeof origClone === 'function') {
      target.clone = function () {
        const c = origClone.apply(this, arguments);
        if (tracks.has(this) && c) {
          watchTrack(c, displayTracks.has(this));
          if (!halting) recount();
        }
        return c;
      };
    }
    return !onInstance && typeof origStop === 'function';
  };
  const protoPatched = patchStopClone(proto, false);
  const watchTrack = (t, display) => {
    if (!t || tracks.has(t)) return;
    if (display) displayTracks.add(t);
    tracks.add(t);
    if (!protoPatched) patchStopClone(t, true);
    if (typeof t.addEventListener === 'function') t.addEventListener('ended', recount);
  };
  const watch = (stream, display) => {
    if (!stream || typeof stream.getTracks !== 'function') return;
    for (const t of stream.getTracks()) watchTrack(t, display);
    recount();
  };
  const wrap = (name, display) => {
    const orig = md[name];
    if (typeof orig !== 'function') return;
    md[name] = function () {
      return Promise.resolve(orig.apply(md, arguments)).then((stream) => {
        watch(stream, display);
        return stream;
      });
    };
  };
  wrap('getUserMedia', false);
  wrap('getDisplayMedia', true);
  root.window.addEventListener('__w3ir_media_halt', () => {
    halting = true;
    try {
      for (const t of [...tracks]) { try { t.stop(); } catch { /* доріжка вже зупинена */ } }
      tracks.clear();
    } finally { halting = false; }
    recount();
  });
}

const HALT_JS = 'window.dispatchEvent(new CustomEvent("__w3ir_media_halt"))';

function haltInPage(wc) {
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
  const run = (frame) => {
    if (!frame || (typeof frame.isDestroyed === 'function' && frame.isDestroyed())) return;
    try { const p = frame.executeJavaScript(HALT_JS); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch { /* фрейм уже закрито */ }
    const kids = frame.frames || [];
    for (const c of kids) run(c);
  };
  try { if (wc.mainFrame) run(wc.mainFrame); } catch { /* немає фрейма */ }
}

// Запис екрана: спершу питання, і лише після згоди — джерело всього екрана. Без жесту й у вікні ШІ — відмова.
function attachDisplayCapture(ses, { dialog, BrowserWindow, desktopCapturer, tr }) {
  let asking = false;
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    if (asking) { callback(null); return; }
    try {
      if (!request || ses.__w3irAgent || !request.userGesture || !request.frame) { callback(null); return; }
      const origin = request.securityOrigin || '';
      let host = '';
      try { host = new URL(origin).hostname; } catch { host = ''; }
      const ask = {
        type: 'question',
        buttons: [tr('Дозволити запис екрана'), tr('Заборонити')],
        defaultId: 1,
        cancelId: 1,
        message: tr('{0} хоче записати весь екран.', host || tr('Цей сайт')),
        detail: tr('Буде показано весь екран, а не окреме вікно. Зупинити запис можна червоною крапкою на панелі інструментів.'),
      };
      const parent = BrowserWindow.fromWebContents(request.frame.webContents);
      asking = true;
      let r;
      try { r = parent ? await dialog.showMessageBox(parent, ask) : await dialog.showMessageBox(ask); }
      finally { asking = false; }
      if (!r || r.response !== 0) { callback(null); return; }
      const f = request.frame;
      if (!f || (typeof f.isDestroyed === 'function' && f.isDestroyed()) || (typeof f.origin === 'string' && origin && f.origin !== origin)) {
        callback(null);
        return;
      }
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      if (!sources.length) { callback(null); return; }
      const stream = { video: sources[0] };
      if (request.audioRequested) stream.audio = 'loopback';
      callback(stream);
    } catch { callback(null); }
  });
}

module.exports = { installMediaWatch, acceptMediaEvent, clampCount, haltInPage, attachDisplayCapture, HALT_JS };
