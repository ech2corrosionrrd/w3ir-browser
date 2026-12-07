'use strict';
// Стан запису камери, мікрофона й екрана по вкладках. Крапка на панелі й «забрати доступ».
const { haltInPage } = require('./media-watch');

function emptyCounts() { return { video: 0, audio: 0, display: 0 }; }

function sameCounts(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.video === b.video && a.audio === b.audio && a.display === b.display;
}

function sumFrames(frames) {
  const out = emptyCounts();
  if (!frames) return out;
  for (const f of frames.values()) {
    out.video += f.video || 0;
    out.audio += f.audio || 0;
    out.display += f.display || 0;
  }
  return out;
}

function hostOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.hostname;
  } catch { /* немає адреси */ }
  return '';
}

const methods = {
  noteMedia(tab, frameId, counts) {
    if (!tab) return;
    if (!tab.mediaFrames) tab.mediaFrames = new Map();
    const next = (counts.video + counts.audio + counts.display) > 0 ? counts : null;
    const prev = tab.mediaFrames.get(frameId) || null;
    if (sameCounts(prev, next)) return;
    if (next) tab.mediaFrames.set(frameId, next);
    else tab.mediaFrames.delete(frameId);
    this.push();
  },

  mediaSummary() {
    const sites = [];
    for (const t of this.tabs) {
      const s = sumFrames(t.mediaFrames);
      if (s.video + s.audio + s.display === 0) continue;
      sites.push({ id: t.id, host: hostOf(this.tabUrl(t)) || 'вкладка', video: s.video, audio: s.audio, display: s.display });
    }
    return { sites };
  },

  stopMedia() {
    for (const t of this.tabs) {
      const s = sumFrames(t.mediaFrames);
      if (s.video + s.audio + s.display === 0) continue;
      const origins = new Set();
      const addOrigin = (raw) => {
        try {
          const u = new URL(raw);
          if (u.protocol === 'https:' || u.protocol === 'http:') origins.add(u.origin);
        } catch { /* немає адреси */ }
      };
      addOrigin(this.tabUrl(t));
      const wc = t.view && t.view.webContents;
      if (wc) {
        try {
          const tree = wc.mainFrame && wc.mainFrame.framesInSubtree;
          if (Array.isArray(tree)) for (const f of tree) addOrigin(f && f.url);
        } catch { /* фрейми вже закрито */ }
      }
      const ses = t.ses || this.ses;
      for (const origin of origins) {
        if (s.video > 0) this.ctx.setSitePerm(ses, origin, 'camera', null);
        if (s.audio > 0) this.ctx.setSitePerm(ses, origin, 'microphone', null);
        if (s.video === 0 && s.audio === 0) this.ctx.setSitePerm(ses, origin, 'media', null);
      }
      if (wc) haltInPage(wc);
      t.mediaFrames = new Map();
    }
    this.push();
  },
};

function hasActiveMedia(tab) {
  if (!tab || !tab.mediaFrames) return false;
  const s = sumFrames(tab.mediaFrames);
  return (s.video + s.audio + s.display) > 0;
}

module.exports = { methods, sumFrames, hostOf, sameCounts, hasActiveMedia };
