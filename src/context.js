'use strict';
const { app, session, dialog, BrowserWindow, net, clipboard, desktopCapturer } = require('electron');
const { ClipGuard } = require('./clip-guard');
const { t: tr } = require('./i18n');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Store } = require('./store');
const { Notes } = require('./notes');
const { isGoogleUrl, cleanUserAgent } = require('./chrome-identity');
const { isBlockedUrl } = require('./blocklist');
const { Downloads } = require('./downloads');
const { Vault } = require('./vault');
const { Sync } = require('./sync');
const { GitHub } = require('./github');
const { Agent } = require('./agent');
const { Threats } = require('./threats');
const { Places, BookmarkStore } = require('./places');
const { Assistant } = require('./assistant');
const arweave = require('./arweave');
const ipfs = require('./ipfs');
// Гаманець і міст Ledger тягнуть ethers (≈60 мс завантаження), тому вантажаться при першому зверненні, а не на старті
const ledgerBridge = () => require('./ledger-bridge');
const { parse: parseHost } = require('tldts-experimental');
const { attachCosmetic } = require('./adblock');
const { stripTracking, upgradeHttps } = require('./urlrules');
const { queryMatcher } = require('./util');
const { i18n } = require('./i18n');
const prot = require('./protection');

const PAGES = path.join(__dirname, '..', 'pages');
const UI = path.join(__dirname, '..', 'ui');

const DEFAULT_SETTINGS = {
  homepage: 'w3ir://newtab',
  searchEngine: 'google',
  startup: 'newtab', // newtab | restore
  ollamaUrl: '', // локальна адреса Ollama (порожньо = http://127.0.0.1:11434)
  ollamaModel: '',
  adblock: true,
  cookieBanners: true, // списки «annoyances» (cookie-банери) у блокувальнику; спільне для профілів
  sendGpc: true,
  showBookmarksBar: true,
  askDownload: false,
  downloadDir: '',
  httpsFirst: true,
  stripTracking: true,
  sleepTabs: true,
  sleepMinutes: 15, // через скільки хвилин неактивна вкладка засинає (5, 15, 30, 60, 120)
  verticalTabs: false,
  savePasswords: true,
  theme: 'dark',
  language: 'auto',
  adblockAllow: [],
  darkSites: [], // сайти (домени), для яких увімкнено темний вигляд
  safeBrowsing: true,
  safeAllow: [],
  autoUpdate: true,
  betaChannel: false, // отримувати пре-релізи (теги vX.Y.Z-beta.N на GitHub)
  updateFeed: '',
  keywords: '',
  walletEnabled: false,
  walletInject: true,
  arweaveForSites: false, // window.arweaveWallet лише за вибором: підпис транзакцій Arweave не підтримується
  walletHidden: false, // гаманець приховано (дані збережено; показати можна на сторінці гаманця з майстер-паролем)
  walletReauthMinutes: 2, // через скільки хвилин гаманець знову просить майстер-пароль для підтверджень (2, 5, 10, 15)
  walletAskAccount: true, // щоразу питати, яким рахунком авторизуватись на сайті (навіть якщо сайт уже підключено)
  walletNftAnyHost: false, // дозволити завантаження метаданих і картинок NFT з довільних https-сайтів (вони бачать ваш IP)
  walletPrices: true, // орієнтовні ціни в USD (CoinGecko); без цього гаманець не звертається до сервісу цін
  walletChain: 1,
  torrentConfirm: true,
  autolockMinutes: 15,
  protection: 'standard', // standard | strict | maximum (src/protection.js)
  fingerprintProtection: false, // округлення вимірів, маскування процесора, мікрошум Canvas
  blockCamera: false, // заборонити сайтам запитувати камеру без явного дозволу «Дозволити» в панелі сайту
  blockMicrophone: false, // те саме для мікрофона
  clearKeepSites: '', // домени, де не скидається вхід під час очищення cookie та даних сайтів
  clearKeepPinned: true, // не скидати вхід на сайтах, відкритих у закріплених вкладках
  cleanOnExit: false, // автоматично очищувати вибрані дані під час виходу з браузера
  cleanOnExitHistory: true,
  cleanOnExitDownloads: true,
  cleanOnExitCookies: false,
  cleanOnExitCache: false,
};

const ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=%s' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=%s' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=%s' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=%s' },
};

const ALWAYS_ALLOW = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock', 'speaker-selection']);
const ASK = {
  camera: 'камери',
  microphone: 'мікрофона',
  geolocation: 'вашого місцезнаходження',
  notifications: 'надсилання сповіщень',
  'clipboard-read': 'читання буфера обміну',
};

function originOf(u) { try { return new URL(u).origin; } catch { return ''; } }

function createContext({ id = 'default', dir, shared, manager } = {}) {
  const dataDir = dir || app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true });
  shared = shared || { blocker: null, blockerPreload: null, sessions: [] };
  const places = new Places(dataDir);
  const ctx = {
    id,
    dir: dataDir,
    manager: manager || null,
    session: id === 'default' ? session.defaultSession : session.fromPartition('persist:profile-' + id),
    settingsStore: new Store('settings', DEFAULT_SETTINGS, dataDir),
    places,
    clipGuard: new ClipGuard(() => clipboard.readText()),
    bookmarksStore: new BookmarkStore(places),
    notes: new Notes(new Store('notes', { items: [] }, dataDir)),
    windowStore: new Store('window', {}, dataDir),
    sessionStore: new Store('session', { windows: [] }, dataDir),
    permsStore: new Store('permissions', {}, dataDir),
    extStore: new Store('extensions', { items: [] }, dataDir),
    sessions: shared.sessions,
    upgraded: new Map(),
    httpsBypass: new Set(),
    presenting: false, // демонстрація екрана: лише в пам'яті, після виходу вимикається
    windows: new Set(),
    registry: new Map(), // webContents.id -> { win, tab }
    incognitoSessions: new Map(),
    containerSessions: new Map(), // id контейнера вкладок → постійна сесія (src/containers.js)
    quitting: false,
    ENGINES,
    DEFAULT_SETTINGS,
  };

  // блокувальник і його preload спільні для всіх профілів
  for (const k of ['blocker', 'blockerPreload']) Object.defineProperty(ctx, k, { get: () => shared[k], set: (v) => { shared[k] = v; } });
  ctx.profile = () => (manager ? manager.info(id) : { id, name: 'Основний', color: '#5a8dee' });
  ctx.cfg = () => ctx.settingsStore.data;
  ctx.bookmarks = () => ctx.bookmarksStore.data;
  ctx.downloads = new Downloads(ctx);

  const userData = dataDir;
  ctx.vault = new Vault({ dir: userData, autolockMinutes: ctx.cfg().autolockMinutes, onChange: () => { ctx.pushAll(); if (ctx._wallet) ctx._wallet.onVaultChange(); } });
  // Гаманець створюється при першому зверненні; прогрів після старту інтерфейсу, щоб перша сторінка не чекала на завантаження ethers
  Object.defineProperty(ctx, 'wallet', {
    configurable: true, enumerable: true,
    get() { if (!ctx._wallet) { const { Wallet } = require('./wallet'); ctx._wallet = new Wallet(ctx); } return ctx._wallet; },
    set(v) { ctx._wallet = v; },
  });
  const warm = setTimeout(() => { try { void ctx.wallet; } catch (e) { console.error('Wallet warm-up failed', e && e.message); } }, 1500);
  if (warm.unref) warm.unref();
  ctx.ledger = () => (ctx._ledger = ctx._ledger || new (ledgerBridge().LedgerBridge)(ctx));
  ctx.arweave = arweave;
  // Захист від шахрайських сайтів: списки спільні для всіх профілів і лежать у теці основного профілю
  shared.threats = shared.threats || { lists: null };
  ctx.threats = new Threats({
    dir: manager ? manager.dirOf('default') : dataDir, cfg: () => ctx.cfg(), history: () => ctx.places.list(), bookmarks: () => ctx.bookmarks(),
    shared: shared.threats.lists ? shared.threats : undefined, onChange: () => ctx.pushAll(),
  });
  if (!shared.threats.lists) shared.threats = ctx.threats.shared;
  ctx.sync = new Sync({
    dir: userData,
    bookmarks: {
      get: () => ctx.bookmarks(),
      set: (arr) => { ctx.bookmarksStore.data = arr; ctx.bookmarksStore.save(); },
    },
    onChange: () => ctx.pushAll(),
  });
  ctx.github = new GitHub({
    dir: userData,
    onChange: () => { ctx.pushAll(); for (const w of ctx.windows) w.refreshGithubOverlay(); },
  });
  if (ctx.github.connected()) setTimeout(() => ctx.github.start(), 5000);
  if (id === 'default') {
    // керування браузером ШІ (MCP): вимкнено, доки користувач не ввімкне в налаштуваннях
    ctx.agent = new Agent({ ctx, dir: userData, onChange: () => { for (const w of ctx.windows) w.push(); } });
    if (ctx.agent.state.enabled) setTimeout(() => ctx.agent.start(), 3000);
    // локальний ШІ-помічник (Ollama): працює лише за запитом користувача зі сторінки w3ir://assistant
    ctx.assistant = new Assistant({ ctx, agent: () => ctx.agent });
  }
  if (ctx.sync.state.data.enabled) { ctx.sync.start(); setTimeout(() => ctx.sync.syncNow(), 4000); }

  // Усі зміни закладок проходять тут — потрібні мітки часу та надгробки для синхронізації.
  ctx.bookmarkSet = (url, title) => {
    const l = ctx.bookmarks();
    const now = Date.now();
    const b = l.find(x => x.url === url);
    if (b) { b.title = title; b.mod = now; } else l.push({ url, title, added: now, mod: now });
    delete ctx.sync.tomb()[url];
    ctx.bookmarksStore.save();
    ctx.sync.schedule();
    ctx.pushAll();
  };
  ctx.bookmarkDelete = (url) => {
    const l = ctx.bookmarks();
    const i = l.findIndex(x => x.url === url);
    if (i < 0) return;
    l.splice(i, 1);
    ctx.sync.tomb()[url] = Date.now();
    ctx.bookmarksStore.save();
    ctx.sync.schedule();
    ctx.pushAll();
  };

  // ---------- реєстр вікон / вкладок ----------
  ctx.register = (wc, win, tab) => { ctx.registry.set(wc.id, { win, tab }); ctx.applyWebrtc(wc); };
  // режим захисту: політика WebRTC для вкладки (решта правил діє у webRequest нижче)
  ctx.protection = () => prot.level(ctx.cfg().protection);
  ctx.applyWebrtc = (wc) => { try { wc.setWebRTCIPHandlingPolicy(prot.webrtcPolicy(ctx.protection())); } catch { /* вкладку закрито */ } };
  ctx.applyProtection = () => { for (const e of ctx.registry.values()) { if (e.tab && e.tab.view) ctx.applyWebrtc(e.tab.view.webContents); } };
  ctx.unregister = (wc) => ctx.registry.delete(wc.id);
  ctx.entryFor = (wc) => ctx.registry.get(wc.id);
  ctx.winFor = (wc) => (ctx.registry.get(wc.id) || {}).win;
  ctx.pushAll = () => { for (const w of ctx.windows) w.push(); };
  ctx.flushPending = () => { for (const w of ctx.windows) w.flushPending(); };
  ctx.relayoutAll = () => { for (const w of ctx.windows) { w.layout(); w.push(); } };
  // лічильники захисту за сеанс (лише в пам'яті, на диск не пишуться): показуються на сторінці «Панель»
  ctx.stats = { since: Date.now(), blocked: 0, cookies: 0, https: 0, threats: 0 };
  ctx.onBlocked = (wcId) => {
    ctx.stats.blocked++;
    const e = ctx.registry.get(wcId);
    if (e && e.tab) { e.tab.blocked++; e.win.push(); }
  };

  // ---------- керування сайтами: дозволи, винятки блокувальника, дані ----------
  ctx.siteKey = (host) => { try { return parseHost(String(host)).domain || String(host).toLowerCase(); } catch { return String(host).toLowerCase(); } };
  ctx.topHost = (wcId) => {
    const e = ctx.registry.get(wcId);
    if (!e || !e.tab) return '';
    try { return new URL(e.tab.view.webContents.getURL()).hostname.toLowerCase(); } catch { return ''; }
  };
  ctx.adblockAllowed = (host) => !!host && (/^accounts\.(google|youtube)\./i.test(host) || (ctx.cfg().adblockAllow || []).includes(ctx.siteKey(host)));
  ctx.setAdblockAllowed = (host, allowed) => {
    const key = ctx.siteKey(host);
    const list = ctx.cfg().adblockAllow = ctx.cfg().adblockAllow || [];
    const i = list.indexOf(key);
    if (allowed && i < 0 && list.length < 500) list.push(key);
    if (!allowed && i >= 0) list.splice(i, 1);
    ctx.settingsStore.save();
  };
  ctx.darkAllowed = (host) => !!host && (ctx.cfg().darkSites || []).includes(ctx.siteKey(host));
  ctx.setDark = (host, on) => {
    const key = ctx.siteKey(host);
    const list = ctx.cfg().darkSites = ctx.cfg().darkSites || [];
    const i = list.indexOf(key);
    if (on && i < 0 && list.length < 500) list.push(key);
    if (!on && i >= 0) list.splice(i, 1);
    ctx.settingsStore.save();
  };
  ctx.noJsAllowed = (host) => !!host && (ctx.cfg().noJsSites || []).includes(ctx.siteKey(host));
  ctx.setNoJs = (host, on) => {
    const key = ctx.siteKey(host);
    const list = ctx.cfg().noJsSites = ctx.cfg().noJsSites || [];
    const i = list.indexOf(key);
    if (on && i < 0 && list.length < 500) list.push(key);
    if (!on && i >= 0) list.splice(i, 1);
    ctx.settingsStore.save();
  };
  ctx.blockIframesAllowed = (host) => !!host && (ctx.cfg().blockIframesSites || []).includes(ctx.siteKey(host));
  ctx.setBlockIframes = (host, on) => {
    const key = ctx.siteKey(host);
    const list = ctx.cfg().blockIframesSites = ctx.cfg().blockIframesSites || [];
    const i = list.indexOf(key);
    if (on && i < 0 && list.length < 500) list.push(key);
    if (!on && i >= 0) list.splice(i, 1);
    ctx.settingsStore.save();
  };
  // Дозволи: у звичайних сеансах — у файлі профілю, в інкогніто — лише в пам'яті сеансу
  ctx.permStore = (ses) => ses.__w3irPerms || ctx.permsStore.data;
  ctx.permDecision = (ses, origin, permission) => {
    const o = originOf(origin);
    if (!o || o === 'null') return null;
    const store = ctx.permStore(ses);
    if (permission === 'media') {
      const cam = ctx.permDecision(ses, o, 'camera');
      const mic = ctx.permDecision(ses, o, 'microphone');
      if (cam === false || mic === false) return false;
      if (cam === true && mic === true) return true;
      const leg = store[o + '|media'];
      return typeof leg === 'boolean' ? leg : null;
    }
    const v = store[o + '|' + permission];
    if (typeof v === 'boolean') return v;
    if (permission === 'camera' || permission === 'microphone') {
      const leg = store[o + '|media'];
      if (typeof leg === 'boolean') return leg;
    }
    return null;
  };
  ctx.sitePerms = (ses, origin) => Object.fromEntries(Object.keys(ASK).map(p => [p, ctx.permDecision(ses, origin, p)]));
  ctx.setSitePerm = (ses, origin, perm, value) => {
    const o = originOf(origin);
    if ((!ASK[perm] && perm !== 'media') || !o || o === 'null') return false;
    const store = ctx.permStore(ses);
    const put = (p) => {
      const key = o + '|' + p;
      if (value === null || value === undefined) delete store[key];
      else store[key] = !!value;
    };
    if (perm === 'media') {
      delete store[o + '|media'];
      put('camera');
      put('microphone');
    } else {
      if ((perm === 'camera' || perm === 'microphone') && typeof store[o + '|media'] === 'boolean') {
        const prev = store[o + '|media'];
        delete store[o + '|media'];
        const other = perm === 'camera' ? 'microphone' : 'camera';
        if (!(o + '|' + other in store)) store[o + '|' + other] = prev;
      }
      put(perm);
    }
    if (!ses.__w3irPerms) ctx.permsStore.save();
    return true;
  };
  ctx.siteCookies = async (ses, host) => {
    const base = ctx.siteKey(host);
    const all = await ses.cookies.get({});
    return all.filter(c => { const d = String(c.domain || '').replace(/^\./, '').toLowerCase(); return d === base || d.endsWith('.' + base); });
  };
  ctx.clearSiteData = async (ses, host) => {
    const cookies = await ctx.siteCookies(ses, host);
    for (const c of cookies) {
      const d = String(c.domain).replace(/^\./, '');
      try { await ses.cookies.remove((c.secure ? 'https://' : 'http://') + d + (c.path || '/'), c.name); } catch { /* ignore */ }
    }
    for (const origin of [`https://${host}`, `http://${host}`]) {
      try { await ses.clearStorageData({ origin }); } catch { /* ignore */ }
    }
    return cookies.length;
  };

  // ---------- введення в адресний рядок ----------
  ctx.resolveInput = (input) => {
    input = String(input || '').trim();
    if (!input) return null;
    if (/^javascript:/i.test(input)) return null;
    if (/^(https?|file|about|w3ir|view-source|ar|ipfs|ipns):/i.test(input)) return input;
    const kw = ctx.keywordUrl(input);
    if (kw) return kw;
    if (!/\s/.test(input)) {
      if (/^(localhost|(\d{1,3}\.){3}\d{1,3})(:\d+)?([/?#].*)?$/i.test(input)) return 'http://' + input;
      if (/^[^\s/?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(input)) return 'https://' + input;
    }
    const engine = ENGINES[ctx.cfg().searchEngine] || ENGINES.google;
    return engine.url.replace('%s', encodeURIComponent(input));
  };
  // Ключові слова адресного рядка: «gh owner/repo», «npm react», власні — у налаштуваннях
  ctx.keywordUrl = (input) => {
    const m = /^(\S+)\s+(.+)$/.exec(input);
    if (!m) return null;
    const kw = m[1].toLowerCase();
    const q = m[2].trim();
    const enc = encodeURIComponent;
    const repo = /^[\w.-]+\/[\w.-]+$/.test(q);
    const gh = (suffix, fallback) => (repo ? `https://github.com/${q}${suffix}` : fallback);
    switch (kw) {
      case 'gh': return gh('', /^[\w-]+$/.test(q) ? `https://github.com/${q}` : `https://github.com/search?q=${enc(q)}&type=repositories`);
      case 'ghi': return gh('/issues', `https://github.com/search?q=${enc(q)}&type=issues`);
      case 'ghp': return gh('/pulls', `https://github.com/search?q=${enc(q)}&type=pullrequests`);
      case 'gha': return gh('/actions', null);
      case 'ghc': return gh('/commits', `https://github.com/search?q=${enc(q)}&type=code`);
      case 'npm': return `https://www.npmjs.com/search?q=${enc(q)}`;
      case 'mdn': return `https://developer.mozilla.org/search?q=${enc(q)}`;
      case 'yt': return `https://www.youtube.com/results?search_query=${enc(q)}`;
      case 'wiki': return `https://uk.wikipedia.org/w/index.php?search=${enc(q)}`;
      case 'crates': return `https://crates.io/search?q=${enc(q)}`;
      case 'pypi': return `https://pypi.org/search/?q=${enc(q)}`;
      case 'ipfs': return ipfs.parseIpfsUrl(`ipfs://${q}`) ? `ipfs://${q}` : null;
      case 'ipns': return ipfs.parseIpfsUrl(`ipns://${q}`) ? `ipns://${q}` : null;
      case 'eth': return /^0x[0-9a-fA-F]{64}$/.test(q) ? `https://etherscan.io/tx/${q}` : /^0x[0-9a-fA-F]{40}$/.test(q) ? `https://etherscan.io/address/${q}` : `https://etherscan.io/search?q=${enc(q)}`;
      case 'sol': return /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(q) ? `https://solscan.io/tx/${q}` : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) ? `https://solscan.io/account/${q}` : null;
      case 'ar': return arweave.isValidTxId(q) ? `ar://${q}` : `https://viewblock.io/arweave/search?q=${enc(q)}`;
    }
    for (const line of String(ctx.cfg().keywords || '').split('\n').slice(0, 100)) {
      const mm = /^\s*(\S+)\s*=\s*(https?:\/\/\S*%s\S*)\s*$/i.exec(line);
      if (mm && mm[1].toLowerCase() === kw) return mm[2].replace('%s', enc(q));
    }
    return null;
  };
  ctx.looksLikeUrl = (input) => {
    const r = ctx.resolveInput(input);
    return !!r && !r.startsWith(ENGINES[ctx.cfg().searchEngine]?.url.split('%s')[0] || '\0');
  };

  // ---------- історія ----------
  ctx.historyAdd = (url, title) => { try { ctx.places.addVisit(url, title); } catch (e) { console.error('history add failed:', e.message); } };
  // ---------- імпорт з інших браузерів ----------
  ctx.importBookmarks = (items) => {
    const l = ctx.bookmarks();
    const have = new Set(l.map(b => b.url));
    const now = Date.now();
    let added = 0;
    for (const it of items) {
      if (have.has(it.url)) continue;
      have.add(it.url);
      l.push({ url: it.url, title: it.title, added: it.added || now, mod: now }); // mod=now, щоб імпорт не «програв» старому видаленню
      delete ctx.sync.tomb()[it.url];
      added++;
    }
    ctx.bookmarksStore.save();
    ctx.sync.schedule();
    ctx.pushAll();
    return { added, skipped: items.length - added };
  };
  ctx.importHistory = (items) => {
    const added = ctx.places.importVisits(items);
    return { added, skipped: items.length - added };
  };
  ctx.historyTitle = (url, title) => { try { ctx.places.setTitle(url, title); } catch { /* ignore */ } };
  ctx.topSites = (limit = 8) => {
    const out = [];
    const seen = new Set();
    const add = (url, title) => {
      const o = originOf(url);
      if (!o || seen.has(o) || out.length >= limit) return;
      seen.add(o);
      out.push({ url, title: title || new URL(url).hostname });
    };
    for (const b of ctx.bookmarks()) add(b.url, b.title);
    for (const t of ctx.places.topOrigins(originOf, limit * 4)) add(t.url, t.title);
    return out;
  };
  ctx.suggest = (text) => {
    const q = String(text || '').trim();
    if (!q) return [];
    if (ctx.presenting) return [{ type: ctx.looksLikeUrl(q) ? 'url' : 'search', title: q, url: q }];
    const matches = queryMatcher(q);
    const items = [{ type: ctx.looksLikeUrl(q) ? 'url' : 'search', title: q, url: q }];
    const seen = new Set();
    const match = (e) => matches(e.title, e.url);
    for (const b of ctx.bookmarks()) {
      if (items.length >= 7) break;
      if (match(b) && !seen.has(b.url)) { seen.add(b.url); items.push({ type: 'bookmark', title: b.title, url: b.url }); }
    }
    for (const e of ctx.places.search(q, { limit: 7 - items.length, exclude: seen })) items.push({ type: 'history', title: e.title, url: e.url });
    return items;
  };

  // ---------- сесія ----------
  ctx.saveSession = () => {
    if (ctx.quitting) return;
    const wins = [...ctx.windows].filter(w => !w.incognito && !w.closing).map(w => w.snapshot()).filter(s => s.urls.length);
    if (!wins.length) return; // не затираємо останній збережений стан
    ctx.sessionStore.data = { windows: wins };
    ctx.sessionStore.save();
  };

  ctx.openWindow = (opts) => {
    const { AppWindow } = require('./app-window');
    return new AppWindow(ctx, opts);
  };

  // ---------- сесії Electron ----------
  ctx.getIncognitoSession = (id) => {
    let ses = ctx.incognitoSessions.get(id);
    if (!ses) {
      ses = session.fromPartition('incognito-' + id + '-' + Date.now());
      ctx.incognitoSessions.set(id, ses);
      ctx.setupSession(ses, true);
    }
    return ses;
  };

  // Контейнер вкладок: власні cookie й сховище; сесія створюється при першому використанні, налаштування як в основної
  ctx.getContainerSession = (cid) => {
    let ses = ctx.containerSessions.get(cid);
    if (!ses) {
      ses = session.fromPartition('persist:container-' + id + '-' + cid);
      ctx.containerSessions.set(cid, ses);
      ctx.setupSession(ses, false);
    }
    return ses;
  };

  ctx.setupSession = (ses, incognito) => {
    ses.protocol.handle('w3ir', (req) => {
      let u;
      try { u = new URL(req.url); } catch { return new Response('Bad request', { status: 400 }); }
      const ext = path.extname(u.pathname);
      if (path.basename(u.pathname) === 'i18n.js') return new Response(i18n.script(), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
      const file = u.hostname === 'ui'
        ? path.join(UI, path.basename(u.pathname))
        : path.join(PAGES, ext ? path.basename(u.pathname) : path.basename(u.hostname) + '.html');
      if (!fs.existsSync(file)) return new Response('Not found', { status: 404 });
      // internal pages must never be framed and must not be sniffed (frame-ancestors cannot be set from a <meta> CSP)
      return net.fetch(pathToFileURL(file).toString()).then((r) => {
        const h = new Headers(r.headers);
        h.set('Content-Security-Policy', "frame-ancestors 'none'");
        h.set('X-Frame-Options', 'DENY');
        h.set('X-Content-Type-Options', 'nosniff');
        h.set('Referrer-Policy', 'no-referrer');
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
      });
    });

    ses.protocol.handle('ar', async (req) => {
      const parsed = arweave.parseArweaveUrl(req.url);
      if (!parsed) {
        return new Response('Invalid Arweave URL format. Use: ar://<43-char-txid>[/path]', {
          status: 400,
          headers: { 'content-type': 'text/plain; charset=utf-8' }
        });
      }
      try {
        const r = await arweave.handleProtocolRequest(parsed, net.fetch);
        const h = new Headers(r.headers);
        h.set('X-Content-Type-Options', 'nosniff');
        h.set('Referrer-Policy', 'no-referrer');
        return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
      } catch (err) {
        return new Response(`Failed to fetch from Arweave gateways: ${err.message}`, {
          status: 502,
          headers: { 'content-type': 'text/plain; charset=utf-8' }
        });
      }
    });

    for (const scheme of ['ipfs', 'ipns']) {
      ses.protocol.handle(scheme, async (req) => {
        const parsed = ipfs.parseIpfsUrl(req.url);
        if (!parsed) return new Response('Invalid address. Use: ipfs://<CID>[/path] or ipns://<name>[/path]', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        try {
          const r = await ipfs.handleProtocolRequest(parsed, net.fetch);
          const h = new Headers(r.headers);
          h.set('X-Content-Type-Options', 'nosniff');
          h.set('Referrer-Policy', 'no-referrer');
          return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
        } catch (err) {
          return new Response(`Failed to fetch from IPFS gateways: ${err.message}`, { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        }
      });
    }

    ctx.sessions.push(ses);
    attachCosmetic(ctx, ses);

    const baseBeforeRequest = (details, cb) => {
      const cfg = ctx.cfg();
      const url = details.url;
      if (details.resourceType === 'mainFrame') {
        if (details.method === 'GET' && /^https?:/i.test(url)) {
          let target = url;
          if (cfg.stripTracking) target = stripTracking(target);
          if (cfg.httpsFirst) {
            const up = upgradeHttps(target, ctx.httpsBypass);
            if (up) {
              ctx.upgraded.set(up, target);
              ctx.stats.https++;
              if (ctx.upgraded.size > 200) ctx.upgraded.delete(ctx.upgraded.keys().next().value);
              target = up;
            }
          }
          if (cfg.safeBrowsing !== false) {
            const th = ctx.threats.check(target);
            if (th) { ctx.stats.threats++; return cb({ redirectURL: ctx.threats.warningUrl(th, target) }); }
          }
          if (target !== url) return cb({ redirectURL: target });
        }
        return cb({});
      }
      const topHost = ctx.topHost(details.webContentsId);
      if (details.resourceType === 'subFrame' && topHost && ctx.blockIframesAllowed(topHost)) {
        if (prot.isThirdParty(url, topHost, ctx.siteKey)) {
          if (details.webContentsId) ctx.onBlocked(details.webContentsId);
          return cb({ cancel: true });
        }
      }
      if (details.resourceType === 'script' && topHost && ctx.noJsAllowed(topHost)) {
        if (details.webContentsId) ctx.onBlocked(details.webContentsId);
        return cb({ cancel: true });
      }
      if (cfg.adblock && /^https?:/i.test(url) && !ctx.adblockAllowed(topHost)) {
        if (ctx.blocker) {
          return ctx.blocker.onBeforeRequest(details, (resp) => {
            if ((resp.cancel || resp.redirectURL) && details.webContentsId) ctx.onBlocked(details.webContentsId);
            cb(resp);
          });
        }
        if (isBlockedUrl(url)) {
          if (details.webContentsId) ctx.onBlocked(details.webContentsId);
          return cb({ cancel: true });
        }
      }
      cb({});
    };
    // pages controlled by the AI agent: resolve the host in the network layer and refuse private addresses (DNS rebinding / SSRF)
    ses.webRequest.onBeforeRequest((details, cb) => {
      const a = ctx.agent;
      if (a && /^(https?|wss?):/i.test(details.url) && a.guardsContents(details.webContentsId)) {
        const nav = details.resourceType === 'mainFrame' || details.resourceType === 'subFrame';
        return (nav ? a.netGuard(ses, details.url) : a.subresourceGuard(ses, details.url)).then(blocked => (blocked ? cb({ cancel: true }) : baseBeforeRequest(details, cb)), () => baseBeforeRequest(details, cb));
      }
      baseBeforeRequest(details, cb);
    });
    // second line of defence: the real peer address after the connection (resolution may differ from the pre-check)
    ses.webRequest.onResponseStarted((details) => {
      try {
        const a = ctx.agent;
        if (a && details.ip && a.guardsContents(details.webContentsId)) a.lateIpCheck(details); // усі типи запитів, не лише навігації
      } catch { /* ignore */ }
    });
    // сторонній запит у суворому режимі, якщо для верхнього сайту не вимкнено «щити»
    const thirdParty = (details) => {
      if (!prot.isStrict(ctx.cfg().protection) || details.resourceType === 'mainFrame' || !/^https?:/i.test(details.url)) return false;
      const top = ctx.topHost(details.webContentsId);
      return !!top && !ctx.adblockAllowed(top) && prot.isThirdParty(details.url, top, ctx.siteKey);
    };
    ses.webRequest.onHeadersReceived((details, cb) => {
      if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') {
        try {
          const host = details.resourceType === 'mainFrame' ? new URL(details.url).hostname : ctx.topHost(details.webContentsId);
          if (host && ctx.noJsAllowed(host)) {
            // Кілька політик діють разом (найсуворіша виграє), тож CSP самого сайту лишається
            const h = details.responseHeaders || {};
            const key = Object.keys(h).find(k => k.toLowerCase() === 'content-security-policy') || 'content-security-policy';
            h[key] = [...(h[key] || []), "script-src 'none'"];
            return cb({ responseHeaders: h });
          }
        } catch { /* ignore */ }
      }
      if (thirdParty(details) && prot.stripSetCookie(details.responseHeaders)) {
        ctx.stats.cookies++;
        const done = cb;
        cb = (resp) => done(resp && resp.responseHeaders ? resp : { ...(resp || {}), responseHeaders: details.responseHeaders });
      }
      if (ctx.blocker && ctx.cfg().adblock && /^https?:/i.test(details.url) && !ctx.adblockAllowed(ctx.topHost(details.webContentsId))) return ctx.blocker.onHeadersReceived(details, cb);
      cb({});
    });
    ses.webRequest.onBeforeSendHeaders((details, cb) => {
      if (thirdParty(details)) {
        if (prot.stripCookieRequest(details.requestHeaders)) ctx.stats.cookies++;
        if (ctx.protection() === 'maximum') prot.dropReferrer(details.requestHeaders);
      }
      if (ctx.cfg().sendGpc) { details.requestHeaders['Sec-GPC'] = '1'; details.requestHeaders['DNT'] = '1'; }
      // Вхід Google відхиляє клієнтів без бренду «Google Chrome» (узгоджено з navigator.userAgentData, див. app-window.js)
      if (isGoogleUrl(details.url)) {
        for (const k of Object.keys(details.requestHeaders)) if (k.toLowerCase() === 'user-agent') delete details.requestHeaders[k];
        details.requestHeaders['User-Agent'] = cleanUserAgent(ses.getUserAgent());
        const major = process.versions.chrome.split('.')[0];
        const h = details.requestHeaders;
        for (const k of Object.keys(h)) if (k.toLowerCase() === 'sec-ch-ua') delete h[k];
        h['sec-ch-ua'] = `"Chromium";v="${major}", "Google Chrome";v="${major}", "Not_A Brand";v="24"`;
      }
      cb({ requestHeaders: details.requestHeaders });
    });

    if (incognito) ses.__w3irPerms = {};
    const decisions = () => ctx.permStore(ses);
    const remember = (key, val) => { decisions()[key] = val; if (!incognito) ctx.permsStore.save(); };

    const { attachDisplayCapture } = require('./media-watch');
    attachDisplayCapture(ses, { dialog, BrowserWindow, desktopCapturer, tr });
    ses.setPermissionRequestHandler((wc, permission, cb, details) => {
      if (permission === 'display-capture') return cb(!ses.__w3irAgent);
      if (ALWAYS_ALLOW.has(permission)) return cb(true);
      if (ses.__w3irAgent) return cb(false); // ШІ-агент не отримує дозволів (камера, геолокація…)
      if (permission === 'media') {
        const origin = originOf((details && (details.securityOrigin || details.requestingUrl)) || (wc && wc.getURL()));
        if (!origin || origin === 'null') return cb(false);
        const types = details && Array.isArray(details.mediaTypes) && details.mediaTypes.length ? details.mediaTypes : ['video', 'audio'];
        const wantCam = types.includes('video');
        const wantMic = types.includes('audio');
        if (!wantCam && !wantMic) return cb(false);
        const camDec = wantCam ? ctx.permDecision(ses, origin, 'camera') : true;
        const micDec = wantMic ? ctx.permDecision(ses, origin, 'microphone') : true;
        if (camDec === false || micDec === false) return cb(false);
        if (wantCam && ctx.cfg().blockCamera && camDec !== true) return cb(false);
        if (wantMic && ctx.cfg().blockMicrophone && micDec !== true) return cb(false);
        if (camDec === true && micDec === true) return cb(true);
        const needCam = wantCam && camDec !== true;
        const needMic = wantMic && micDec !== true;
        const what = needCam && needMic ? tr('камери та мікрофона') : needCam ? tr(ASK.camera) : tr(ASK.microphone);
        const parent = (wc && (ctx.winFor(wc) || {}).win) || BrowserWindow.getFocusedWindow();
        dialog.showMessageBox(parent, {
          type: 'question',
          buttons: [tr('Дозволити'), tr('Заблокувати')],
          defaultId: 1, cancelId: 1,
          title: tr('Запит дозволу'),
          message: tr('{0} запитує доступ до {1}', origin, what),
          checkboxLabel: tr('Запам\'ятати вибір для цього сайту'),
        }).then(r => {
          const allow = r.response === 0;
          if (r.checkboxChecked) {
            if (needCam) ctx.setSitePerm(ses, origin, 'camera', allow);
            if (needMic) ctx.setSitePerm(ses, origin, 'microphone', allow);
          }
          cb(allow);
        }).catch(() => cb(false));
        return;
      }
      if (!ASK[permission]) return cb(false);
      const origin = originOf((details && details.requestingUrl) || (wc && wc.getURL()));
      if (!origin || origin === 'null') return cb(false);
      const known = ctx.permDecision(ses, origin, permission);
      if (typeof known === 'boolean') return cb(known);
      const parent = (wc && (ctx.winFor(wc) || {}).win) || BrowserWindow.getFocusedWindow();
      dialog.showMessageBox(parent, {
        type: 'question',
        buttons: [tr('Дозволити'), tr('Заблокувати')],
        defaultId: 1, cancelId: 1,
        title: tr('Запит дозволу'),
        message: tr('{0} запитує доступ до {1}', origin, tr(ASK[permission])),
        checkboxLabel: tr('Запам\'ятати вибір для цього сайту'),
      }).then(r => {
        const allow = r.response === 0;
        if (r.checkboxChecked) remember(origin + '|' + permission, allow);
        cb(allow);
      }).catch(() => cb(false));
    });
    // WebHID для Ledger: лише службова сторінка w3ir://ledger й лише пристрої виробника Ledger (див. src/ledger-bridge.js)
    ses.setDevicePermissionHandler((details) => ledgerBridge().allowDevice(details));
    ses.setPermissionCheckHandler((wc, permission, origin, details) => {
      if (ALWAYS_ALLOW.has(permission)) return true;
      if (permission === 'hid') return ledgerBridge().isHelperOrigin(origin);
      if (permission === 'display-capture') return !ses.__w3irAgent;
      if (ses.__w3irAgent) return false;
      if (permission === 'media') {
        const mt = details && details.mediaType;
        if (mt === 'video') return ctx.permDecision(ses, origin, 'camera') === true;
        if (mt === 'audio') return ctx.permDecision(ses, origin, 'microphone') === true;
        return ctx.permDecision(ses, origin, 'camera') === true && ctx.permDecision(ses, origin, 'microphone') === true;
      }
      return ctx.permDecision(ses, origin, permission) === true;
    });

    ctx.downloads.attach(ses, incognito);
  };

  ctx.setupSession(ctx.session, false);
  return ctx;
}

module.exports = { createContext, DEFAULT_SETTINGS, ENGINES, ASK };
