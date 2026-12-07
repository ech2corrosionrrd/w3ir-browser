'use strict';
const { app, protocol, Menu, BrowserWindow, powerMonitor, nativeTheme } = require('electron');
const { t: tr } = require('./src/i18n');
const path = require('path');

app.enableSandbox(); // усі рендерери — в пісочниці
// Вікно, перекрите іншими вікнами, лишається «видимим» для Chromium: інакше віддалені кліки й знімки ШІ-агента (вікно агента часто
// під іншими) мовчки не виконуються, бо рендерер перекритого вікна не обробляє введення.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

// Встановлена збірка не запускається з параметрами налагодження (відкритий порт керування сторінками): див. src/launch-guard.js
if (require('./src/launch-guard').shouldBlock({ argv: process.argv, packaged: app.isPackaged, env: process.env })) {
  if (!process.env.W3IR_NO_DIALOG) try { require('electron').dialog.showErrorBox('W3IR Browser', 'Запуск із параметрами налагодження (--remote-debugging-port, --inspect тощо) заблоковано з міркувань безпеки.\nДля тестування встановіть змінну середовища W3IR_ALLOW_DEBUG=1.'); } catch { /* ignore */ }
  app.exit(2);
  return;
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'w3ir', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'ar', privileges: { secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'ipfs', privileges: { secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'ipns', privileges: { secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// Лише для розробки/тестів: окрема тека даних (ізоляція від встановленої копії та власне блокування одного екземпляра)
if (!app.isPackaged && process.env.W3IR_USER_DATA) app.setPath('userData', process.env.W3IR_USER_DATA);

// Лише для розробки: запис вихідних запитів у файл (npm run net-audit), у пакованій збірці не вмикається
if (!app.isPackaged && process.env.W3IR_NET_AUDIT) require('./src/net-audit').install(app, process.env.W3IR_NET_AUDIT);

// Crash log without secrets + handlers: errors are logged (not swallowed silently); repeated fatal errors end the app safely
const { CrashLog, install: installCrashHandlers } = require('./src/crash-log');
const crashLog = new CrashLog(path.join(app.getPath('userData'), 'crash.log'));
app.on('render-process-gone', (e, wc, d) => crashLog.note('render-process-gone', { message: d && d.reason }, { exitCode: d && d.exitCode }));
app.on('child-process-gone', (e, d) => crashLog.note('child-process-gone', { message: d && d.reason }, { type: d && d.type, exitCode: d && d.exitCode }));

if (!app.requestSingleInstanceLock()) { app.quit(); return; }

const { ProfileManager } = require('./src/profiles');
const { registerIpc } = require('./src/ipc');
const { flushAll } = require('./src/store');
const { closeAllPlaces } = require('./src/places');
const { initBlocker } = require('./src/adblock');
const { Updater, installerIsRunning } = require('./src/updater');

let manager;
installCrashHandlers(process, crashLog, {
  flush: () => { try { flushAll(); } catch { /* ignore */ } },
  onFirst: () => { try { const w = ctx && [...ctx.windows].pop(); if (w) w.toast(tr('Сталася внутрішня помилка. Подробиці записано в журнал crash.log.')); } catch { /* ignore */ } },
  onRepeated: () => { try { flushAll(); closeAllPlaces(); } catch { /* ignore */ } app.exit(1); },
});
let ctx; // основний профіль

const urlsFromArgv = (argv) => argv.filter(a => /^https?:\/\//i.test(a));

app.on('second-instance', (e, argv) => {
  if (!manager) return;
  const urls = urlsFromArgv(argv);
  // Посилання з інших програм відкриваються в основному профілі
  if (urls.length) manager.open('default', { urls });
  else {
    const w = [...ctx.windows].pop();
    if (w) { if (w.win.isMinimized()) w.win.restore(); w.win.focus(); } else manager.launch('default');
  }
});

let exitCleaned = false;
app.on('before-quit', (e) => {
  if (manager) for (const c of manager.all()) {
    c.vault.lock();
    if (!exitCleaned) c.saveSession();
    c.quitting = true;
  }
  flushAll();
  if (!exitCleaned && manager) {
    const tasks = manager.all().filter(c => c.cfg().cleanOnExit);
    if (tasks.length) {
      exitCleaned = true;
      e.preventDefault();
      const { runExitClean } = require('./src/privacy-clean');
      Promise.race([
        Promise.allSettled(tasks.map(c => runExitClean(c))),
        new Promise(r => setTimeout(r, 4000)),
      ]).finally(() => {
        try { flushAll(); } catch { /* ignore */ }
        app.quit();
      });
    } else {
      exitCleaned = true;
    }
  }
});
app.on('will-quit', () => {
  try { flushAll(); } catch (e) { crashLog.note('flush-on-quit', e); }
  try { closeAllPlaces(); } catch (e) { crashLog.note('places-close', e); }
});
// Windows logoff/shutdown: write pending data before the session ends
app.on('browser-window-created', (e, w) => w.on('session-end', () => {
  try { if (manager) for (const c of manager.all()) { c.vault.lock(); c.saveSession(); } flushAll(); closeAllPlaces(); } catch (err) { crashLog.note('session-end', err); }
}));
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  app.setAppUserModelId('com.w3ir.browser');
  // Не запускаємося, поки триває встановлення оновлення (інакше браузер і інсталятор заважатимуть одне одному)
  if (app.isPackaged && await installerIsRunning()) {
    const f = path.join(app.getPath('userData'), 'update-attempt.json');
    let to = '';
    try { to = JSON.parse(require('fs').readFileSync(f, 'utf8')).to; } catch { /* немає спроби */ }
    if (to && to !== app.getVersion()) {
      require('electron').dialog.showMessageBoxSync({ type: 'info', buttons: ['OK'], message: tr('Триває встановлення оновлення'), detail: tr('Зачекайте приблизно 30 секунд — браузер запуститься сам після завершення.') });
      app.exit(0);
      return;
    }
  }
  manager = new ProfileManager();
  ctx = manager.ctx('default');
  // W3IR_LANG (uk|en|…) перекриває мову — для тестів; у режимі автотестів завжди українська (рядки тестів українські)
  require('./src/i18n').i18n.setLang(process.env.W3IR_LANG || (process.env.W3IR_SMOKE === 'security' ? 'uk' : ctx.cfg().language), app.getLocale());
  nativeTheme.themeSource = ['system', 'light', 'dark'].includes(ctx.cfg().theme) ? ctx.cfg().theme : 'system';
  // Автооновлення (спільне для всіх профілів; налаштування беруться з основного)
  manager.updater = new Updater({
    getCfg: () => ctx.cfg(),
    publicKey: require('./src/update-key'),
    onChange: () => manager.all().forEach(c => c.pushAll()),
    onReady: (v) => manager.all().forEach(c => c.windows.forEach(w => w.toast(`Оновлення ${v} готове й перевірене — натисніть ⬆ у панелі, щоб встановити`))),
    logFile: path.join(app.getPath('userData'), 'updater.log'),
  });
  registerIpc((wc) => manager.ctxOf(wc));
  // Сховища паролів блокуються при блокуванні екрана та сні комп'ютера
  for (const ev of ['lock-screen', 'suspend']) powerMonitor.on(ev, () => manager.all().forEach(c => c.vault.lock()));

  manager.launch('default', urlsFromArgv(process.argv));
  manager.updater.start();
  setTimeout(() => manager.updater.afterStart({
    toast: (t) => { const w = [...ctx.windows].pop(); if (w) w.toast(t); },
    parent: [...ctx.windows].pop() && [...ctx.windows].pop().win,
  }), 4000);
  ctx.threats.start();

  // Розширення Chrome (експериментально) та розумний блокувальник — у фоні, щоб не гальмувати запуск.
  // Вміст теки звіряється з хешем, збереженим при додаванні: змінене ззовні розширення не завантажується, доки його не додано знову.
  const extGuard = require('./src/ext-guard');
  for (const item of ctx.extStore.data.items) {
    let hash;
    try { hash = extGuard.hashDir(item.path); } catch (e) { console.error('Extension unreadable', item.path, e.message); continue; }
    if (item.hash && item.hash !== hash) {
      console.error('Extension changed outside the browser, not loaded', item.path);
      const w = [...ctx.windows].pop();
      if (w) w.toast(tr('Розширення «{0}» змінено поза браузером і не завантажено. Додайте його знову, якщо довіряєте змінам.', item.name || item.path));
      continue;
    }
    if (!item.hash) { item.hash = hash; ctx.extStore.save(); } // розширення, додані до появи хешів: довіра при першому запуску
    ctx.session.extensions.loadExtension(item.path, { allowFileAccess: false })
      .catch(e => console.error('Extension failed', item.path, e.message));
  }
  initBlocker(ctx).then(() => manager.all().forEach(c => c.pushAll())).catch(e => console.error('Adblock engine unavailable, using built-in list:', e.message));

  if (!app.isPackaged && process.env.W3IR_SMOKE) require(process.env.W3IR_SMOKE === 'security' ? './test/security' : process.env.W3IR_SMOKE === 'shots' ? './test/ui-shots' : './test/smoke')(ctx);

  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) manager.launch('default'); });
});
