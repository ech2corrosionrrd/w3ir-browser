'use strict';
// Очищення даних перегляду за період. Історія й список завантажень фільтруються за часом.
// Кеш і дані сайтів Chromium вміє стерти лише повністю — це показує інтерфейс, а не приховує.
// Паролі, гаманець і закладки сюди не входять.

const RANGES = {
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
  month: 28 * 24 * 60 * 60 * 1000,
  all: 0,
};

// Типи сховища сайту для session.clearData. Кеш і список завантажень Chromium — окремо.
const SITE_DATA_TYPES = ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers', 'fileSystems', 'webSQL'];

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

function sessionList(ctx, win) {
  const list = [];
  const add = (s) => { if (s && !list.includes(s)) list.push(s); };
  add(win && win.ses);
  if (win && !win.incognito && ctx.containerSessions) {
    for (const s of ctx.containerSessions.values()) add(s);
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

async function clearSessionData(ses, { cache, cookies }) {
  if (!ses) return;
  if (cookies) {
    if (typeof ses.clearData === 'function') await ses.clearData({ dataTypes: SITE_DATA_TYPES });
    else if (typeof ses.clearStorageData === 'function') await ses.clearStorageData();
  }
  if (cache) {
    if (typeof ses.clearData === 'function') await ses.clearData({ dataTypes: ['cache'] });
    if (typeof ses.clearCache === 'function') await ses.clearCache();
    if (typeof ses.clearCodeCaches === 'function') await ses.clearCodeCaches({});
  }
}

module.exports = {
  RANGES, SITE_DATA_TYPES, CACHE_NUDGE_BYTES, sinceFor, cacheNudge, keptDownloads,
  sessionList, measureSessions, clearSessionData,
};
