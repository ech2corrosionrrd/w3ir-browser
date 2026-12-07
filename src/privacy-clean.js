'use strict';
// Очищення даних перегляду за період. Історія й список завантажень фільтруються за часом.
// Кеш і дані сайтів Chromium вміє стерти лише повністю — це показує інтерфейс, а не приховує.
// Паролі, гаманець і закладки сюди не входять.

const fs = require('fs');
const path = require('path');
const { parse: parseHost } = require('tldts-experimental');
const { CONTAINERS } = require('./containers');

const RANGES = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 28 * 24 * 60 * 60 * 1000,
  all: 0,
};

// Типи сховища сайту для session.clearData / clearStorageData. Кеш і список завантажень Chromium — окремо.
const SITE_DATA_TYPES = ['backgroundFetch', 'cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL'];
const SITE_STORAGES = ['cookies', 'filesystem', 'indexdb', 'localstorage', 'shadercache', 'serviceworkers', 'cachestorage'];

// Тиха підказка на картці сховища, коли кеш переріс цей розмір. Діалог сам не з'являється.
const CACHE_NUDGE_BYTES = 200 * 1024 * 1024;

function sinceFor(range, now = Date.now()) {
  if (!Object.prototype.hasOwnProperty.call(RANGES, range)) return null;
  if (range === 'all') return 0;
  return now - RANGES[range];
}

function cacheNudge(bytes) {
  return Number(bytes) >= CACHE_NUDGE_BYTES;
}

// Залишає живі завантаження і записи старіші за межу. since <= 0 — лишаються лише живі.
function keptDownloads(records, liveIds, since) {
  const live = liveIds instanceof Set ? liveIds : new Set(liveIds || []);
  since = Number(since) || 0;
  return (Array.isArray(records) ? records : []).filter((d) => d && (live.has(d.id) || (since > 0 && Number(d.start) < since)));
}

// Розбирає текстовий список доменів/адрес винятків («github.com, https://mail.google.com») у нормалізовані хости.
function normalizeKeepHost(token) {
  let s = String(token || '').trim().toLowerCase();
  if (!s) return '';
  if (s.startsWith('*.')) s = s.slice(2);
  let host = '';
  if (/^https?:\/\//.test(s)) {
    try { host = new URL(s).hostname.toLowerCase(); } catch { return ''; }
  } else {
    s = s.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/^\.+|\.+$/g, '');
    if (!s || /\s/.test(s)) return '';
    try { host = new URL('https://' + s).hostname.toLowerCase(); } catch { return ''; }
  }
  return /^(localhost|(\d{1,3}\.){3}\d{1,3}|([a-z0-9-]+\.)+[a-z0-9-]{2,})$/.test(host) ? host : '';
}

function parseKeepDomains(raw) {
  const out = [];
  const seen = new Set();
  for (const part of String(raw == null ? '' : raw).split(/[\s,;]+/)) {
    const h = normalizeKeepHost(part);
    if (!h || seen.has(h)) continue;
    seen.add(h);
    out.push(h);
    if (out.length >= 200) break;
  }
  return out;
}

function baseDomain(host) {
  try { return parseHost(String(host), { allowPrivateDomains: true }).domain || String(host).toLowerCase(); } catch { return String(host).toLowerCase(); }
}

function hostMatchesKeep(host, keepSet, keepBases) {
  const h = String(host || '').replace(/^\.+/, '').toLowerCase();
  if (!h) return false;
  if (keepSet.has(h)) return true;
  for (const k of keepSet) if (h.endsWith('.' + k)) return true;
  const b = baseDomain(h);
  return !!b && keepBases.has(b);
}

// Хости закріплених вкладок профілю (з відкритих вікон і збереженої сесії, якщо вікна вже закриті під час виходу).
function pinnedHosts(ctx) {
  const out = new Set();
  if (!ctx) return [];
  const addUrl = (u) => {
    try {
      const x = new URL(String(u || ''));
      if (x.protocol === 'https:' || x.protocol === 'http:') out.add(x.hostname.toLowerCase());
    } catch { /* ignore */ }
  };
  if (ctx.windows) {
    for (const w of ctx.windows) {
      if (!w || w.incognito || !Array.isArray(w.tabs)) continue;
      for (const t of w.tabs) if (t && t.pinned) addUrl(typeof w.tabUrl === 'function' ? w.tabUrl(t) : '');
    }
  }
  const savedWins = ctx.sessionStore && ctx.sessionStore.data && ctx.sessionStore.data.windows;
  if (Array.isArray(savedWins) && (!ctx.windows || ctx.windows.size === 0)) {
    for (const w of savedWins) {
      if (!w || !Array.isArray(w.urls) || !Array.isArray(w.pinned)) continue;
      w.urls.forEach((u, i) => { if (w.pinned[i]) addUrl(u); });
    }
  }
  return [...out];
}

function effectiveKeepHosts(ctx) {
  if (!ctx || typeof ctx.cfg !== 'function') return [];
  const cfg = ctx.cfg();
  const list = parseKeepDomains(cfg.clearKeepSites);
  if (cfg.clearKeepPinned !== false) {
    for (const h of pinnedHosts(ctx)) if (!list.includes(h) && list.length < 250) list.push(h);
  }
  return list;
}

// Будує список origin-винятків для session.clearData, включно з піддоменами cookie SSO (наприклад, accounts.google.com).
async function excludeOriginsForSession(ses, keepHosts) {
  if (!Array.isArray(keepHosts) || !keepHosts.length) return [];
  const keepSet = new Set(keepHosts.map(h => String(h).toLowerCase()));
  const keepBases = new Set(keepHosts.map(baseDomain).filter(Boolean));
  const origins = new Set();
  const addHost = (h) => {
    h = String(h || '').replace(/^\.+/, '').toLowerCase();
    if (!h) return;
    origins.add('https://' + h);
    origins.add('http://' + h);
  };
  for (const h of keepSet) addHost(h);
  for (const b of keepBases) addHost(b);
  if (ses && ses.cookies && typeof ses.cookies.get === 'function') {
    try {
      const all = await ses.cookies.get({});
      for (const c of Array.isArray(all) ? all : []) {
        const d = String((c && c.domain) || '').replace(/^\.+/, '').toLowerCase();
        if (d && hostMatchesKeep(d, keepSet, keepBases)) addHost(d);
      }
    } catch { /* ignore */ }
  }
  return [...origins];
}

function sessionList(ctx, win, { fsMod = fs, containers = CONTAINERS } = {}) {
  const list = [];
  const add = (s) => { if (s && !list.includes(s)) list.push(s); };
  add((win && win.ses) || (ctx && (!win || !win.incognito) && ctx.session));
  if ((!win || !win.incognito) && ctx) {
    if (ctx.containerSessions) {
      for (const s of ctx.containerSessions.values()) add(s);
    }
    if (typeof ctx.getContainerSession === 'function') {
      const rootDir = ctx.manager && typeof ctx.manager.dirOf === 'function' ? ctx.manager.dirOf('default') : ctx.dir;
      if (rootDir) {
        for (const c of containers) {
          if (ctx.containerSessions && ctx.containerSessions.has(c.id)) continue;
          const partDir = path.join(rootDir, 'Partitions', 'container-' + (ctx.id || 'default') + '-' + c.id);
          try { if (fsMod.existsSync(partDir)) add(ctx.getContainerSession(c.id)); } catch { /* ignore */ }
        }
      }
    }
  }
  return list;
}

async function measureSessions(sessions, measureStorage) {
  let cache = 0;
  let site = 0;
  for (const ses of sessions) {
    const root = ses && typeof ses.getStoragePath === 'function' && ses.getStoragePath();
    if (!root) continue;
    const m = await measureStorage(root);
    cache += m.cache || 0;
    site += m.site || 0;
  }
  return { cache, site };
}

async function clearSessionData(ses, { cache, cookies, keepHosts }) {
  if (!ses) return;
  if (cookies) {
    const excludeOrigins = await excludeOriginsForSession(ses, keepHosts);
    if (excludeOrigins.length) {
      if (typeof ses.clearData === 'function') {
        await ses.clearData({ dataTypes: SITE_DATA_TYPES, excludeOrigins, originMatchingMode: 'origin-in-all-contexts' });
      }
      if (typeof ses.clearStorageData === 'function') await ses.clearStorageData({ storages: ['shadercache'] });
    } else {
      if (typeof ses.clearData === 'function') await ses.clearData({ dataTypes: SITE_DATA_TYPES });
      if (typeof ses.clearStorageData === 'function') await ses.clearStorageData({ storages: SITE_STORAGES });
      if (typeof ses.clearSharedDictionaryCache === 'function') await ses.clearSharedDictionaryCache();
    }
  }
  if (cache) {
    if (typeof ses.clearData === 'function') await ses.clearData({ dataTypes: ['cache'] });
    if (typeof ses.clearCache === 'function') await ses.clearCache();
    if (typeof ses.clearCodeCaches === 'function') await ses.clearCodeCaches({});
    if (typeof ses.clearSharedDictionaryCache === 'function') await ses.clearSharedDictionaryCache();
  }
}

// Автоматичне очищення вибраних даних профілю під час виходу з браузера.
async function runExitClean(ctx, opts) {
  if (!ctx || typeof ctx.cfg !== 'function') return { ran: false };
  const cfg = ctx.cfg();
  if (!cfg.cleanOnExit) return { ran: false };
  const wantHistory = !!cfg.cleanOnExitHistory;
  const wantDownloads = !!cfg.cleanOnExitDownloads;
  const wantCookies = !!cfg.cleanOnExitCookies;
  const wantCache = !!cfg.cleanOnExitCache;
  if (!wantHistory && !wantDownloads && !wantCookies && !wantCache) return { ran: false };
  const keepHosts = wantCookies ? effectiveKeepHosts(ctx) : [];
  if (wantHistory && ctx.places) {
    ctx.places.clearSince(0);
    if (cfg.startup !== 'restore' && ctx.sessionStore) {
      ctx.sessionStore.data = { windows: [] };
      ctx.sessionStore.save();
    }
  }
  if (wantDownloads && ctx.downloads) ctx.downloads.clearSince(0);
  if (wantCookies || wantCache) {
    const sessions = sessionList(ctx, null, opts);
    for (const s of sessions) await clearSessionData(s, { cache: wantCache, cookies: wantCookies, keepHosts });
  }
  return { ran: true };
}

module.exports = {
  RANGES, SITE_DATA_TYPES, SITE_STORAGES, CACHE_NUDGE_BYTES, sinceFor, cacheNudge, keptDownloads,
  normalizeKeepHost, parseKeepDomains, hostMatchesKeep, pinnedHosts, effectiveKeepHosts, excludeOriginsForSession,
  sessionList, measureSessions, clearSessionData, runExitClean,
};
