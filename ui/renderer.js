'use strict';
const $ = (id) => document.getElementById(id);
const url = $('url');
let state = { tabs: [], activeId: null };
let sugg = { items: [], sel: 0, open: false };
let blurTimer = null;
let urlTabId = null; // вкладка, адресу якої зараз показує рядок
let urlEdited = false; // користувач щось набрав у рядку адреси
let suggestSeq = 0;
let suggestTimer = null;

// ---------- відображення ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ---------- групи вкладок ----------
let editing = null; // { id, value } — група, яку зараз перейменовують у рядку вкладок
const tabNodes = new Map();
const chipNodes = new Map();

function startEditGroup(id) {
  if (state.presenting) return;
  const g = (state.groups || []).find(x => x.id === id);
  editing = { id, value: g ? g.name : '' };
  render(state);
}

function commitEdit(save) {
  if (!editing) return;
  const e = editing;
  editing = null;
  if (save) api.cmd('groupRename', { id: e.id, name: e.value });
  render(state);
}

function bindChip(chip) {
  let timer = null;
  chip.onclick = () => { clearTimeout(timer); timer = setTimeout(() => api.cmd('groupToggle', Number(chip.dataset.group)), 220); };
  chip.ondblclick = (e) => { e.preventDefault(); clearTimeout(timer); startEditGroup(Number(chip.dataset.group)); };
  chip.oncontextmenu = (e) => { e.preventDefault(); api.cmd('groupMenu', Number(chip.dataset.group)); };
  chip.draggable = true;
  chip.ondragstart = (e) => { e.dataTransfer.setData('text/plain', 'g' + chip.dataset.group); e.dataTransfer.effectAllowed = 'move'; };
  chip.ondragover = (e) => { e.preventDefault(); chip.classList.add('dragover'); };
  chip.ondragleave = () => chip.classList.remove('dragover');
  chip.ondrop = (e) => {
    e.preventDefault();
    chip.classList.remove('dragover');
    const data = e.dataTransfer.getData('text/plain');
    const gid = Number(chip.dataset.group);
    const index = Number(chip.dataset.index);
    if (data.startsWith('g')) { const id = Number(data.slice(1)); if (id && id !== gid) api.cmd('moveGroup', { id, index }); }
    else { const tabId = Number(data); if (tabId) api.cmd('groupAdd', { tabId, groupId: gid }); }
  };
}

function ensureChip(g, index) {
  let chip = chipNodes.get(g.id);
  if (!chip) {
    chip = el('div', 'gchip');
    chip.dataset.group = String(g.id);
    chipNodes.set(g.id, chip);
  }
  chip.dataset.index = String(index);
  const hideName = !!state.presenting;
  chip.className = 'gchip' + (g.collapsed ? ' collapsed' : '') + ((!g.name || hideName) ? ' noname' : '');
  chip.style.setProperty('--gc', g.hex);
  chip.title = hideName
    ? t('Група. Клік згортає або розгортає.')
    : `Група${g.name ? ' «' + g.name + '»' : ''} · вкладок: ${g.count}\nКлік — ${g.collapsed ? 'розгорнути' : 'згорнути'} · Подвійний клік — перейменувати · Правий клік — меню групи\nПеретягніть вкладку сюди, щоб додати її до групи`;
  if (editing && editing.id === g.id) {
    chip.onclick = null;
    chip.ondblclick = null;
    chip.oncontextmenu = null;
    chip.ondragstart = null;
    chip.draggable = false;
    if (!chip.querySelector('input.gedit')) {
      chip.textContent = '';
      const input = el('input', 'gedit');
      input.value = editing.value;
      input.maxLength = 40;
      input.placeholder = 'Назва групи';
      input.oninput = () => { editing.value = input.value; };
      input.onkeydown = (e) => { if (e.key === 'Enter') commitEdit(true); else if (e.key === 'Escape') commitEdit(false); e.stopPropagation(); };
      input.onblur = () => commitEdit(true);
      chip.append(input);
      setTimeout(() => { input.focus(); input.select(); }, 0);
    }
    return chip;
  }
  bindChip(chip);
  let name = chip.querySelector(':scope > .gname');
  if (!name) {
    chip.textContent = '';
    name = el('span', 'gname', hideName ? '' : g.name);
    chip.append(name);
  } else if (name.textContent !== (hideName ? '' : (g.name || ''))) name.textContent = hideName ? '' : (g.name || '');
  let count = chip.querySelector(':scope > .gcount');
  if (g.collapsed) {
    if (!count) chip.append(el('span', 'gcount', String(g.count)));
    else count.textContent = String(g.count);
  } else if (count) count.remove();
  return chip;
}

function bindTab(tab) {
  tab.oncontextmenu = (e) => { e.preventDefault(); api.cmd('tabMenu', Number(tab.dataset.id)); };
  tab.draggable = true;
  tab.ondragstart = (e) => { e.dataTransfer.setData('text/plain', String(tab.dataset.id)); e.dataTransfer.effectAllowed = 'move'; };
  tab.ondragend = (e) => {
    if (e.dataTransfer.dropEffect !== 'none' || (e.clientX === 0 && e.clientY === 0)) return;
    if (e.clientY > 90 || e.clientY < -4 || e.clientX < 0 || e.clientX > innerWidth) api.cmd('tabToWindow', { id: Number(tab.dataset.id), drag: true });
  };
  tab.ondragover = (e) => { e.preventDefault(); tab.classList.add('dragover'); };
  tab.ondragleave = () => tab.classList.remove('dragover');
  tab.ondrop = (e) => {
    e.preventDefault();
    tab.classList.remove('dragover');
    const data = e.dataTransfer.getData('text/plain');
    const index = Number(tab.dataset.index);
    if (data.startsWith('g')) {
      const gid = Number(data.slice(1));
      const cur = (state.tabs || []).find(x => x.id === Number(tab.dataset.id));
      if (gid && (!cur || gid !== cur.group)) api.cmd('moveGroup', { id: gid, index });
      return;
    }
    const id = Number(data);
    if (id && id !== Number(tab.dataset.id)) api.cmd('moveTab', { id, index });
  };
  tab.onmousedown = (e) => { if (e.button === 0) api.cmd('switchTab', Number(tab.dataset.id)); };
  tab.onauxclick = (e) => { if (e.button === 1) { e.preventDefault(); api.cmd('closeTab', Number(tab.dataset.id)); } };
}

function tabSignature(t, s, grp) {
  return [
    t.id === s.activeId, t.pinned ? 1 : 0, t.sleeping ? 1 : 0, t.split || '', t.loading ? 1 : 0,
    s.presenting ? 1 : 0,
    t.favicon || '', t.ai || '', t.audible ? 1 : 0, t.muted ? 1 : 0, t.title, t.url,
    t.container ? t.container.color + '\n' + t.container.label : '',
    grp ? String(grp.id) + '\n' + grp.hex + '\n' + (grp.name || '') : '',
  ].join('\0');
}

function fillTab(tab, t, s, grp) {
  tab.className = 'tab' + (t.id === s.activeId ? ' active' : '') + (t.pinned ? ' pinned' : '') + (t.sleeping ? ' sleeping' : '') + (t.split ? ' split' : '');
  if (t.container) { tab.classList.add('contained'); tab.style.setProperty('--cc', t.container.color); }
  else tab.style.removeProperty('--cc');
  const masked = !!s.presenting;
  let title = masked
    ? 'Вкладка. Правий клік — меню вкладки, середня кнопка — закрити, перетягніть, щоб змінити порядок.'
    : (t.container ? t.container.label + '\n' : '') + t.title + (t.url ? '\n' + t.url : '') + (t.pinned ? '\n📌 Закріплена вкладка' : '') + (t.sleeping ? '\n💤 Спляча вкладка: оживе при відкритті' : '') +
    '\n\nПравий клік — меню вкладки (групи, закріплення…) · Середня кнопка — закрити · Перетягніть — змінити порядок або додати до групи';
  if (grp) { tab.classList.add('ingroup'); tab.style.setProperty('--gc', grp.hex); if (!masked) title = `Група${grp.name ? ' «' + grp.name + '»' : ''}\n` + title; }
  else tab.style.removeProperty('--gc');
  tab.title = title;
  tab.textContent = '';
  const pinLetter = () => {
    let host = ''; try { host = new URL(t.url).hostname.replace(/^www\./, ''); } catch { /* ignore */ }
    return el('span', 'pinletter', ((host || t.title || '?').trim()[0] || '?').toUpperCase());
  };
  if (!masked && t.loading) tab.append(el('span', 'spin'));
  else if (!masked && t.favicon) {
    const img = el('img', 'fav');
    img.src = t.favicon;
    img.onerror = () => { if (t.pinned) img.replaceWith(pinLetter()); else img.remove(); };
    tab.append(img);
  }
  if (!masked && t.pinned && !t.favicon && !t.loading) tab.append(pinLetter());
  if (t.ai) {
    const b = el('span', 'ai' + (t.ai === 'control' ? ' ctl' : ''), t.ai === 'control' ? 'ШІ ✎' : 'ШІ');
    b.title = t.ai === 'control' ? 'ШІ може керувати цією вкладкою (меню вкладки → припинити)' : 'ШІ може читати цю вкладку (меню вкладки → припинити)';
    tab.append(b);
  }
  if (t.split) { const b = el('span', 'splitmark', t.split === 'L' ? '◧' : '◨'); b.title = 'Розділений екран: ця вкладка показана поруч з іншою'; tab.append(b); }
  tab.append(el('span', 'title', masked ? 'Вкладка' : t.title));
  if (t.audible || t.muted) {
    const b = el('button', 'ico', t.muted ? '🔇' : '🔊');
    b.title = t.muted ? 'Вкладку приглушено. Клік — увімкнути звук' : 'Вкладка відтворює звук. Клік — вимкнути';
    b.onmousedown = (e) => e.stopPropagation();
    b.onclick = (e) => { e.stopPropagation(); api.cmd('muteTab', Number(tab.dataset.id)); };
    tab.append(b);
  }
  const close = el('button', 'close', '✕');
  close.title = 'Закрити вкладку (Ctrl+W)';
  close.onmousedown = (e) => e.stopPropagation();
  close.onclick = (e) => { e.stopPropagation(); api.cmd('closeTab', Number(tab.dataset.id)); };
  tab.append(close);
}

function ensureTab(t, s, grp, index) {
  let tab = tabNodes.get(t.id);
  if (!tab) {
    tab = el('div', 'tab');
    tab.dataset.id = String(t.id);
    tabNodes.set(t.id, tab);
    bindTab(tab);
  }
  tab.dataset.index = String(index);
  const sig = tabSignature(t, s, grp);
  if (tab.dataset.sig !== sig) {
    tab.dataset.sig = sig;
    fillTab(tab, t, s, grp);
  }
  return tab;
}

function paintTabs(s) {
  const tabsEl = $('tabs');
  const groupsById = new Map((s.groups || []).map(g => [g.id, g]));
  const chipShown = new Set();
  const keepTabs = new Set();
  const keepChips = new Set();
  const order = [];
  s.tabs.forEach((t, index) => {
    const grp = t.group ? groupsById.get(t.group) : null;
    if (grp && !chipShown.has(grp.id)) {
      chipShown.add(grp.id);
      keepChips.add(grp.id);
      order.push(ensureChip(grp, index));
    }
    if (grp && grp.collapsed) return;
    keepTabs.add(t.id);
    order.push(ensureTab(t, s, grp, index));
  });
  for (const [id, node] of tabNodes) if (!keepTabs.has(id)) { node.remove(); tabNodes.delete(id); }
  for (const [id, node] of chipNodes) if (!keepChips.has(id)) { node.remove(); chipNodes.delete(id); }
  let same = tabsEl.children.length === order.length;
  if (same) for (let i = 0; i < order.length; i++) if (tabsEl.children[i] !== order[i]) { same = false; break; }
  if (same) return;
  for (const child of [...tabsEl.children]) if (!order.includes(child)) child.remove();
  for (const node of order) tabsEl.appendChild(node);
}

function render(s) {
  renderSplitBar(s.splitGeom);
  const enteredPresenting = !!s.presenting && !state.presenting;
  state = s;
  window.__updState = s.update && s.update.state;
  document.body.classList.toggle('incog', s.incognito);
  document.body.classList.toggle('vertical', !!s.vertical);
  if (s.presenting && editing) editing = null;
  if (enteredPresenting) $('find').value = '';
  document.body.classList.toggle('presenting', !!s.presenting);
  $('present').hidden = !s.presenting;
  if (s.presenting && sugg.open) closeSuggest();
  $('incog').hidden = !s.incognito;
  $('incog').textContent = s.agent ? 'Керує ШІ' : 'Інкогніто';
  $('incog').title = s.agent ? 'Це вікно під керуванням ШІ: тимчасове, без ваших входів. Зупинити: Налаштування → Керування браузером ШІ' : 'Приватне вікно: історія, cookie та паролі не зберігаються і стираються після закриття';
  const pr = $('profile');
  const prof = s.profile || { id: 'default' };
  pr.hidden = !!s.presenting || prof.id === 'default';
  document.body.classList.toggle('profiled', prof.id !== 'default');
  if (prof.id !== 'default') {
    pr.textContent = '● ' + prof.name;
    pr.title = `Профіль «${prof.name}»: окремі закладки, історія, паролі та cookie. Клік — керування профілями`;
    document.body.style.setProperty('--pcolor', prof.color);
  }

  paintTabs(s);

  const a = s.tabs.find(t => t.id === s.activeId);
  if (a) {
    $('back').disabled = !a.canBack;
    $('forward').disabled = !a.canForward;
    $('reload').textContent = a.loading ? '✕' : '⟳';
    $('reload').title = a.loading ? 'Зупинити' : 'Оновити (Ctrl+R)';
    // інша вкладка — завжди її адреса (навіть якщо рядок у фокусі); та сама — не затираємо набраний текст
    if (a.id !== urlTabId || document.activeElement !== url || !urlEdited) { if (url.value !== a.url) url.value = a.url; urlEdited = false; }
    urlTabId = a.id;
    const sec = $('sec');
    sec.className = '';
    if (a.secure) sec.textContent = '🔒';
    else if (/^http:/.test(a.url)) { sec.textContent = '⚠ Не захищено'; sec.className = 'warn'; }
    else sec.textContent = 'ⓘ';
    renderShield(a.blocked);
  }
  $('reader').hidden = !s.readable;
  $('star').textContent = s.bookmarked ? '★' : '☆';
  $('star').classList.toggle('on', !!s.bookmarked);
  $('star').disabled = !a || !/^(https?|file):/.test(a.url);

  const upd = $('upd');
  const us = s.update || { state: 'idle' };
  upd.hidden = !['ready', 'downloading', 'available'].includes(us.state);
  upd.classList.toggle('ready', us.state === 'ready');
  upd.title = us.state === 'ready' ? `Оновлення ${us.version} готове й перевірене. Клік — встановити та перезапустити`
    : us.state === 'downloading' ? `Завантаження оновлення${us.percent ? ' (' + us.percent + ' %)' : ''}…`
    : `Доступне оновлення ${us.version}. Клік — відкрити налаштування оновлень`;
  $('copilot').hidden = !s.assistant;
  const mcp = $('mcpon');
  mcp.hidden = !s.mcp;
  if (s.mcp) {
    mcp.classList.toggle('shared', s.mcp.shares > 0);
    mcp.title = (s.mcp.shares > 0 ? `Керування браузером ШІ (MCP) увімкнено, ШІ має доступ до ваших вкладок: ${s.mcp.shares}.` : 'Керування браузером ШІ (MCP) увімкнено: локальний сервер чекає на команди.')
      + ' ' + (s.mcp.autoOffHours ? `Вимкнеться сам після ${s.mcp.autoOffHours} год без дій ШІ.` : 'Автовимкнення не налаштовано.') + ' ' + 'Клік — налаштування.';
  }
  const gh = $('gh');
  gh.hidden = !s.github.connected;
  gh.textContent = '🐙';
  if (s.github.count > 0) gh.append(el('span', 'badge', s.github.count > 99 ? '99+' : String(s.github.count)));
  renderDownloads(s.downloads);
  renderVault(s.vault);
  renderMedia(s.media);

  const bm = $('bookmarks');
  bm.textContent = '';
  for (const b of s.bookmarks) {
    const item = el('span', 'bm', b.title || b.url);
    item.title = `${b.title || b.url}\n${b.url}\n\nКлік — відкрити · Правий клік — видалити закладку`;
    item.onclick = () => api.cmd('go', b.url);
    item.onauxclick = (e) => { if (e.button === 1) api.cmd('newTab'), setTimeout(() => api.cmd('go', b.url), 50); };
    item.oncontextmenu = (e) => { e.preventDefault(); api.cmd('removeBookmark', b.url); };
    bm.append(item);
  }
  bm.hidden = s.bookmarks.length === 0;
  renderSide(s);
}

function renderShield(count) {
  const sh = $('shield');
  sh.textContent = '🛡';
  sh.classList.toggle('off', !state.adblock);
  sh.title = state.adblock
    ? `W3IR Shield: захист приватності (заблоковано: ${count}). Клік — деталі захисту`
    : 'W3IR Shield вимкнено. Клік — деталі захисту';
  if (state.adblock && count > 0) sh.append(el('span', 'badge', count > 99 ? '99+' : String(count)));
}

function renderVault(v) {
  const b = $('vault');
  b.textContent = v.status === 'unlocked' ? '🔑' : '🔒';
  b.title = { none: 'Менеджер паролів: сховища ще немає — клік, щоб створити', locked: 'Менеджер паролів заблоковано — клік, щоб розблокувати', unlocked: `Менеджер паролів розблоковано${v.count ? `. Для цього сайту збережено облікових записів: ${v.count} — клік, щоб заповнити` : '. Клік — заповнити пароль на цій сторінці'}` }[v.status];
  if (v.count > 0) b.append(el('span', 'badge', String(v.count)));
}

function renderMedia(m) {
  const b = $('media');
  const sites = (m && m.sites) || [];
  b.hidden = sites.length === 0;
  if (!sites.length) return;
  const cam = sites.some(x => x.video > 0);
  const mic = sites.some(x => x.audio > 0);
  const scr = sites.some(x => x.display > 0);
  b.textContent = [cam && '📷', mic && '🎤', scr && '🖥'].filter(Boolean).join(' ');
  const what = [cam && t('Камера'), mic && t('Мікрофон'), scr && t('Екран')].filter(Boolean).join(', ');
  b.title = sites.length === 1
    ? t('{0} зараз записує: {1}. Клік зупиняє запис і забирає збережений дозвіл.', sites[0].host, what)
    : `${t('Запис іде на {0} сайтах. Клік зупиняє його й забирає збережені дозволи.', sites.length)} (${what})`;
}

function renderDownloads(d) {
  const b = $('dl');
  b.textContent = '⬇';
  b.title = d && d.active > 0 ? `Завантажується файлів: ${d.active}${d.percent >= 0 ? ' (' + d.percent + ' %)' : ''}. Клік — відкрити список` : 'Завантаження (Ctrl+J): прогрес, пауза, відкриття файлів';
  if (d && d.active > 0) b.append(el('span', 'badge', d.percent >= 0 ? d.percent + '%' : '…'));
}

// ---------- підказки ----------
function sendSuggest() {
  const r = $('omni').getBoundingClientRect();
  api.cmd('showSuggest', {
    items: sugg.items, selected: sugg.sel,
    rect: { left: r.left, bottom: r.bottom, width: r.width },
  });
  sugg.open = sugg.items.length > 0;
}

function closeSuggest() {
  suggestSeq++;
  if (sugg.open) api.cmd('closeSuggest');
  sugg = { items: [], sel: 0, open: false };
}

function restoreUrl() {
  const a = state.tabs.find(t => t.id === state.activeId);
  url.value = a ? a.url : '';
  urlEdited = false;
}

url.addEventListener('input', () => {
  urlEdited = true;
  if (state.presenting) { closeSuggest(); return; }
  clearTimeout(suggestTimer);
  suggestTimer = setTimeout(async () => {
    const seq = ++suggestSeq;
    const text = url.value;
    const items = await api.suggest(text);
    if (seq !== suggestSeq || document.activeElement !== url) return;
    sugg = { items, sel: 0, open: false };
    sendSuggest();
  }, 60);
});

url.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const text = url.value;
    closeSuggest();
    api.cmd('go', text);
    url.blur();
  } else if (e.key === 'Escape') {
    closeSuggest();
    restoreUrl();
    url.blur();
  } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && sugg.items.length) {
    e.preventDefault();
    const n = sugg.items.length;
    sugg.sel = (sugg.sel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    url.value = sugg.items[sugg.sel].url;
    sendSuggest();
  }
});
url.addEventListener('focus', () => { clearTimeout(blurTimer); setTimeout(() => url.select(), 0); });
url.addEventListener('blur', () => {
  clearTimeout(blurTimer);
  blurTimer = setTimeout(() => { closeSuggest(); restoreUrl(); }, 150);
});

// ---------- кнопки ----------
$('newtab').onclick = () => api.cmd('newTab');
$('profile').onclick = () => api.cmd('openPage', 'profiles');
$('present').onclick = () => api.cmd('togglePresenting');
$('media').onclick = () => api.cmd('stopMedia');
$('back').onclick = () => api.cmd('back');
$('forward').onclick = () => api.cmd('forward');
$('reload').onclick = () => api.cmd('reload');
$('home').onclick = () => api.cmd('home');
$('sec').onclick = () => { const r = $('omni').getBoundingClientRect(); api.cmd('siteInfo', { bottom: Math.round(r.bottom + 2), left: Math.round(r.left) }); };
$('star').onclick = () => api.cmd('bookmark');
$('reader').onclick = () => api.cmd('reader');
$('upd').onclick = () => api.cmd((window.__updState === 'ready') ? 'updateInstall' : 'openPage', (window.__updState === 'ready') ? undefined : 'settings');
$('gh').onclick = () => api.cmd('githubMenu', Math.round($('toolbar').getBoundingClientRect().bottom));
$('copilot').onclick = () => api.cmd('openPage', 'assistant');
$('mcpon').onclick = () => api.cmd('openPage', 'settings');
$('sleepall').onclick = () => api.cmd('sleepInactive');
$('vault').onclick = () => api.cmd('vaultMenu', Math.round($('toolbar').getBoundingClientRect().bottom));
$('shield').onclick = () => {
  const r = $('shield').getBoundingClientRect();
  const right = Math.max(8, Math.round(window.innerWidth - r.right));
  api.cmd('shieldInfo', { bottom: Math.round(r.bottom + 2), right });
};
$('shield').onauxclick = (e) => {
  if (e.button === 1) api.cmd('toggleAdblock');
};
$('shield').oncontextmenu = (e) => {
  e.preventDefault();
  api.cmd('toggleAdblock');
};
$('dl').onclick = () => api.cmd('openPage', 'downloads');
$('menu').onclick = () => api.cmd('menu', Math.round($('toolbar').getBoundingClientRect().bottom));
$('tabbar').addEventListener('dblclick', (e) => { if (e.target === $('tabbar')) api.cmd('newTab'); });

// ---------- пошук на сторінці ----------
const findInput = $('find');
function doFind(forward, next) {
  api.cmd('findText', { text: findInput.value, forward, next });
  if (!findInput.value) $('findcount').textContent = '';
}
function openFind() {
  $('findbar').hidden = false;
  findInput.focus();
  findInput.select();
}
function closeFind() {
  $('findbar').hidden = true;
  $('findcount').textContent = '';
  api.cmd('findStop');
}
findInput.addEventListener('input', () => doFind(true, false));
findInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doFind(!e.shiftKey, true);
  else if (e.key === 'Escape') closeFind();
});
$('findnext').onclick = () => doFind(true, true);
$('findprev').onclick = () => doFind(false, true);
$('findclose').onclick = closeFind;

// ---------- події від головного процесу ----------
// ---------- розділений екран: межа, яку можна перетягнути ----------
let splitGeom = null;
function renderSplitBar(g) {
  splitGeom = g;
  const bar = $('splitbar');
  bar.hidden = !g;
  if (!g) return;
  bar.style.left = Math.round(g.left + (g.width - g.gap) * g.ratio) + 'px';
  bar.style.top = g.top + 'px';
  bar.style.height = g.height + 'px';
}
(() => {
  const bar = $('splitbar'), ghost = $('splitghost'), gl = $('sgl'), gr = $('sgr');
  let drag = false, ratio = 0.5;
  const place = (x) => {
    const g = splitGeom;
    ratio = Math.max(0.25, Math.min(0.75, (x - g.left - g.gap / 2) / (g.width - g.gap)));
    const lw = Math.round((g.width - g.gap) * ratio);
    gl.style.width = lw + 'px'; gr.style.width = (g.width - g.gap - lw) + 'px';
  };
  const finish = (send) => {
    if (!drag) return;
    drag = false;
    ghost.hidden = true;
    api.cmd('splitDragEnd', send ? ratio : null);
  };
  bar.onpointerdown = (e) => {
    if (!splitGeom || e.button !== 0) return;
    drag = true;
    ratio = splitGeom.ratio;
    ghost.style.left = splitGeom.left + 'px'; ghost.style.top = splitGeom.top + 'px';
    ghost.style.width = splitGeom.width + 'px'; ghost.style.height = splitGeom.height + 'px';
    api.cmd('splitDragStart');
    place(e.clientX);
    ghost.hidden = false;
    ghost.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  ghost.onpointermove = (e) => { if (drag) place(e.clientX); };
  ghost.onpointerup = () => finish(true);
  ghost.onpointercancel = () => finish(false);
  window.addEventListener('blur', () => finish(false));
  window.addEventListener('keydown', (e) => { if (drag && e.key === 'Escape') finish(false); });
  bar.ondblclick = () => api.cmd('splitRatio', 0.5);
})();

// Поки кнопка миші натиснута, панель не перемальовується: інакше елемент під курсором замінюється між натисканням і відпусканням,
// подія click не виникає, і хрестик вкладки (та інші кнопки) «не працюють» при звичайному, не миттєвому кліку.
let mouseDownAt = 0, pendingState = null;
const releaseState = () => { mouseDownAt = 0; if (pendingState) { const s = pendingState; pendingState = null; render(s); } };
window.addEventListener('mousedown', () => { mouseDownAt = Date.now(); }, true);
for (const ev of ['mouseup', 'dragend', 'drop', 'blur']) window.addEventListener(ev, releaseState, true);
api.on('state', (s) => {
  if (mouseDownAt && Date.now() - mouseDownAt < 3000) { pendingState = s; return; } // запобіжник: втрачене відпускання не блокує інтерфейс
  mouseDownAt = 0; pendingState = null;
  render(s);
});
api.on('focus-url', () => { url.focus(); url.select(); });
api.on('savebar', (d) => {
  const bar = $('savebar');
  if (!d) { bar.hidden = true; return; }
  const who = d.username ? ` (${d.username})` : '';
  $('savetext').textContent = d.kind === 'update' ? `Оновити пароль для ${d.host}${who}?` : `Зберегти пароль для ${d.host}${who}?`;
  $('savego').textContent = d.needs === 'create' ? 'Створити сховище' : d.needs === 'unlock' ? 'Розблокувати і зберегти' : d.kind === 'update' ? 'Оновити' : 'Зберегти';
  $('savenever').hidden = d.needs === 'create';
  bar.hidden = false;
});
$('savego').onclick = () => { $('savebar').hidden = true; api.cmd('vaultSaveAnswer', 'save'); };
$('savenever').onclick = () => { $('savebar').hidden = true; api.cmd('vaultSaveAnswer', 'never'); };
$('savex').onclick = () => { $('savebar').hidden = true; api.cmd('vaultSaveAnswer', 'dismiss'); };
api.on('url-blur', () => url.blur());
api.on('group-edit', (d) => startEditGroup(d.id));
let toastTimer;
api.on('toast', (text) => {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
});
api.on('find-open', openFind);
api.on('find-close', () => { $('findbar').hidden = true; $('findcount').textContent = ''; });
api.on('find-result', (r) => { $('findcount').textContent = r.total ? `${r.active} / ${r.total}` : 'Нічого не знайдено'; });

// Висота панелі змінюється (закладки, пошук) — повідомляємо головний процес.
let lastH = 0;
new ResizeObserver(() => {
  const h = Math.ceil($('root').getBoundingClientRect().height);
  $('side').style.top = h + 'px';
  if (h !== lastH) { lastH = h; api.cmd('uiHeight', h); }
}).observe($('root'));

// ---------- бічна панель: примітки й інструменти ----------
let sideBox = 'notes';
let noteEditing = null;
let calcState = w3irCalc.start();
let timerLeft = 5 * 60;
let timerRun = null;

const CALC_KEYS = [['ac', 'AC'], ['sign', '±'], ['%', '%'], ['/', '÷'], ['7', '7'], ['8', '8'], ['9', '9'], ['*', '×'], ['4', '4'], ['5', '5'], ['6', '6'], ['-', '−'], ['1', '1'], ['2', '2'], ['3', '3'], ['+', '+'], ['back', '⌫'], ['0', '0'], ['.', '.'], ['=', '=']];
const UNIT_OPTS = {
  length: [['m', 'м'], ['km', 'км'], ['cm', 'см'], ['mm', 'мм'], ['mi', 'миля'], ['ft', 'фут'], ['in', 'дюйм']],
  mass: [['kg', 'кг'], ['g', 'г'], ['t', 'т'], ['lb', 'фунт'], ['oz', 'унція']],
  temp: [['c', '°C'], ['f', '°F'], ['k', 'K']],
};

function renderSide(s) {
  $('notesbtn').hidden = !!s.agent;
  $('toolsbtn').hidden = !!s.agent;
  $('notesbtn').classList.toggle('on', s.side === 'notes');
  $('toolsbtn').classList.toggle('on', s.side === 'tools');
  const side = $('side');
  side.hidden = s.side !== 'notes' && s.side !== 'tools';
  if (side.hidden) return;
  $('sidetitle').textContent = s.side === 'tools' ? 'Інструменти' : 'Примітки';
  $('notepane').hidden = s.side !== 'notes';
  $('toolpane').hidden = s.side !== 'tools';
  if (s.side === 'notes') renderNotes(s);
  else showTool(document.querySelector('#tooltabs button.on')?.dataset.tool || 'calc');
}

function renderNotes(s) {
  for (const b of document.querySelectorAll('#notepane .sideboxes button')) b.classList.toggle('on', b.dataset.box === sideBox);
  $('noteempty').hidden = sideBox !== 'trash' || !(s.notes || []).some(n => n.box === 'trash');
  const q = $('noteq').value.trim().toLowerCase();
  const list = $('notelist');
  list.textContent = '';
  const items = (s.notes || []).filter(n => n.box === sideBox && (!q || `${n.title}\n${n.text}\n${n.url}`.toLowerCase().includes(q)));
  if (!items.length) {
    list.append(el('p', 'sideempty', sideBox === 'archive' ? 'Архів порожній.' : sideBox === 'trash' ? 'Смітник порожній.' : 'Нотаток ще немає. Натисніть «Створити нотатку».'));
    return;
  }
  for (const n of items) {
    const card = el('div', 'notecard');
    const titleEl = el('div', 'notet', n.title || 'Без назви');
    if (n.title) titleEl.setAttribute('data-notr', '');
    card.append(titleEl);
    if (n.text) {
      const bodyEl = el('div', 'noteb', n.text);
      bodyEl.setAttribute('data-notr', '');
      card.append(bodyEl);
    }
    if (n.url) {
      const link = el('button', 'noteu', n.url);
      link.setAttribute('data-notr', '');
      link.onclick = () => api.cmd('go', n.url);
      card.append(link);
    }
    const row = el('div', 'noterow');
    const add = (label, fn) => { const b = el('button', '', label); b.type = 'button'; b.onclick = fn; row.append(b); };
    if (sideBox === 'notes') {
      add('Змінити', () => openNote(n));
      add('В архів', () => api.cmd('notesOp', { op: 'move', id: n.id, box: 'archive' }));
      add('У смітник', () => api.cmd('notesOp', { op: 'move', id: n.id, box: 'trash' }));
    } else if (sideBox === 'archive') {
      add('Повернути', () => api.cmd('notesOp', { op: 'move', id: n.id, box: 'notes' }));
      add('У смітник', () => api.cmd('notesOp', { op: 'move', id: n.id, box: 'trash' }));
    } else {
      add('Відновити', () => api.cmd('notesOp', { op: 'move', id: n.id, box: 'notes' }));
      add('Видалити', () => api.cmd('notesOp', { op: 'purge', id: n.id }));
    }
    card.append(row);
    list.append(card);
  }
}

function openNote(n) {
  noteEditing = n ? n.id : '';
  $('noteform').hidden = false;
  $('noteerr').textContent = '';
  $('notetitle').value = n ? n.title : '';
  $('notetext').value = n ? n.text : '';
  const canUrl = !state.incognito;
  $('noteurl').disabled = !canUrl;
  $('noteurl').parentElement.hidden = !canUrl;
  $('noteurl').checked = canUrl && !n;
  $('notetext').focus();
}

function showTool(name) {
  $('toolcalc').hidden = name !== 'calc';
  $('tooltimer').hidden = name !== 'timer';
  $('toolunits').hidden = name !== 'units';
  for (const b of document.querySelectorAll('#tooltabs button')) b.classList.toggle('on', b.dataset.tool === name);
  if (name === 'calc') buildCalc();
  if (name === 'units') fillUnits();
}

function buildCalc() {
  const box = $('calckeys');
  if (box.childElementCount) return;
  for (const [k, label] of CALC_KEYS) {
    const b = el('button', 'ckey' + ('+-*/='.includes(k) ? ' op' : ''), label);
    b.type = 'button';
    b.onclick = () => {
      calcState = w3irCalc.press(calcState, k);
      $('calcdisp').textContent = calcState.err ? 'Помилка' : calcState.display;
    };
    box.append(b);
  }
}

function paintTimer() {
  const m = Math.floor(timerLeft / 60);
  const s = timerLeft % 60;
  $('timerdisp').textContent = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  $('timerdone').hidden = timerLeft !== 0;
}

function fillUnits() {
  const kind = $('unitkind').value;
  for (const sel of [$('unitfrom'), $('unitto')]) {
    const prev = sel.value;
    sel.textContent = '';
    for (const [v, label] of UNIT_OPTS[kind]) sel.append(new Option(label, v));
    if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  }
  if ($('unitfrom').value === $('unitto').value && $('unitto').options.length > 1) $('unitto').selectedIndex = 1;
  paintUnits();
}

function paintUnits() {
  const raw = String($('unitval').value).trim().replace(',', '.');
  const n = raw === '' ? NaN : Number(raw);
  const r = w3irUnits.convert($('unitkind').value, $('unitfrom').value, $('unitto').value, n);
  const shown = r == null ? null : w3irCalc.format(r);
  $('unitout').textContent = shown == null ? '—' : shown;
}

$('notesbtn').onclick = () => api.cmd('sideToggle', 'notes');
$('toolsbtn').onclick = () => api.cmd('sideToggle', 'tools');
$('sideclose').onclick = () => api.cmd('sideToggle', $('toolpane').hidden ? 'notes' : 'tools');
$('notenew').onclick = () => openNote(null);
$('notecancel').onclick = () => { $('noteform').hidden = true; noteEditing = null; };
$('notesave').onclick = async () => {
  const a = (state.tabs || []).find(t => t.id === state.activeId);
  const prev = noteEditing && (state.notes || []).find(n => n.id === noteEditing);
  const url = (!state.incognito && $('noteurl').checked) ? ((a && a.url) || '') : (prev ? prev.url : '');
  const r = await api.cmd('notesOp', { op: noteEditing ? 'update' : 'create', id: noteEditing, title: $('notetitle').value, text: $('notetext').value, url });
  $('noteerr').textContent = r && r.ok ? '' : (r && r.error) || 'Не вдалося зберегти.';
  if (r && r.ok) { $('noteform').hidden = true; noteEditing = null; }
};
$('noteq').oninput = () => renderNotes(state);
$('noteempty').onclick = () => api.cmd('notesOp', { op: 'emptyTrash' });
for (const b of document.querySelectorAll('#notepane .sideboxes button')) b.onclick = () => { sideBox = b.dataset.box; renderNotes(state); };
for (const b of document.querySelectorAll('#tooltabs button')) b.onclick = () => showTool(b.dataset.tool);
$('timerstart').onclick = () => {
  if (timerRun || timerLeft <= 0) return;
  $('timerdone').hidden = true;
  timerRun = setInterval(() => {
    timerLeft -= 1;
    paintTimer();
    if (timerLeft <= 0) { clearInterval(timerRun); timerRun = null; $('timerdone').hidden = false; }
  }, 1000);
};
$('timerpause').onclick = () => { clearInterval(timerRun); timerRun = null; };
$('timerreset').onclick = () => { clearInterval(timerRun); timerRun = null; timerLeft = 5 * 60; paintTimer(); $('timerdone').hidden = true; };
$('unitkind').onchange = fillUnits;
$('unitfrom').onchange = paintUnits;
$('unitto').onchange = paintUnits;
$('unitval').oninput = paintUnits;
