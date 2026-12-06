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
  const watch = (stream, display) => {
    if (!stream || typeof stream.getTracks !== 'function') return;
    for (const t of stream.getTracks()) {
      if (display) displayTracks.add(t);
      tracks.add(t);
      t.addEventListener('ended', recount);
    }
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
    for (const t of tracks) { try { t.stop(); } catch { /* доріжка вже зупинена */ } }
    tracks.clear();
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
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!request || ses.__w3irAgent || !request.userGesture || !request.frame) { callback(null); return; }
      let host = '';
      try { host = new URL(request.securityOrigin).hostname; } catch { host = ''; }
      const ask = {
        type: 'question',
        buttons: [tr('Дозволити запис екрана'), tr('Заборонити')],
        defaultId: 1,
        cancelId: 1,
        message: tr('{0} хоче записати весь екран.', host || tr('Цей сайт')),
        detail: tr('Буде показано весь екран, а не окреме вікно. Зупинити запис можна червоною крапкою на панелі інструментів.'),
      };
      const parent = BrowserWindow.fromWebContents(request.frame.webContents);
      const r = parent ? await dialog.showMessageBox(parent, ask) : await dialog.showMessageBox(ask);
      if (!r || r.response !== 0) { callback(null); return; }
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
      if (!sources.length) { callback(null); return; }
      const stream = { video: sources[0] };
      if (request.audioRequested) stream.audio = 'loopback';
      callback(stream);
    } catch { callback(null); }
  });
}

module.exports = { installMediaWatch, acceptMediaEvent, clampCount, haltInPage, attachDisplayCapture, HALT_JS };
