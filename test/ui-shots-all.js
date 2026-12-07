'use strict';
// Огляд відображення й читабельності всіх вікон: W3IR_SMOKE=shots W3IR_SHOTS=all W3IR_OUT=<папка> W3IR_USER_DATA=<тимч.> npx electron .
// Знімає внутрішні сторінки, панель інструментів, меню, палітру й бічні панелі в темній і світлій темі на двох розмірах вікна
// і записує report.json: низький контраст, дрібний шрифт, обрізаний текст, горизонтальна прокрутка.
const fs = require('fs');
const path = require('path');
const { app, nativeTheme } = require('electron');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const PAGES = ['newtab', 'settings', 'bookmarks', 'history', 'downloads', 'passwords', 'wallet', 'dashboard', 'profiles', 'import', 'help', 'pdftools', 'assistant', 'ledger'];
const SIZES = [[1280, 800], [900, 640]];

// Виконується в сторінці: перелік проблем читабельності видимого тексту
const AUDIT_JS = `(() => {
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const blend = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 });
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && !/gradient/.test(cs.backgroundImage)) return null; // картинка — не оцінюємо
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    if (!stack.length || stack[stack.length - 1].a < 1) base = matchMedia('(prefers-color-scheme: dark)').matches ? { r: 18, g: 18, b: 18, a: 1 } : base;
    for (let i = stack.length - 1; i >= 0; i--) base = blend(stack[i], base);
    return base;
  };
  const label = (el) => (el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''));
  const out = { lowContrast: [], tiny: [], clipped: [], hscroll: document.documentElement.scrollWidth > innerWidth + 2 };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const text = n.textContent.trim();
    if (!text) continue;
    const el = n.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom < 0 || r.top > innerHeight * 3) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.1 || el.closest('[hidden],[aria-hidden="true"]')) continue;
    let op = 1; for (let e = el; e; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
    const fg = parse(cs.color); const bg = bgOf(el);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
    const sample = text.slice(0, 50);
    if (fg && bg) {
      const f = blend({ ...fg, a: fg.a * op }, bg);
      const l1 = lum(f), l2 = lum(bg), ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
      const disabled = el.closest('button:disabled,input:disabled,[aria-disabled="true"]');
      if (ratio < need && !disabled) out.lowContrast.push({ el: label(el), text: sample, ratio: Math.round(ratio * 100) / 100, need, size });
    }
    if (size < 11) out.tiny.push({ el: label(el), text: sample, size });
    if ((el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis') || (el.scrollHeight > el.clientHeight + 2 && /hidden|clip/.test(cs.overflowY) && cs.webkitLineClamp === 'none' && el.clientHeight > 0))
      out.clipped.push({ el: label(el), text: sample });
  }
  for (const k of ['lowContrast', 'tiny', 'clipped']) { out[k + 'Count'] = out[k].length; out[k] = out[k].slice(0, 25); }
  return out;
})()`;

module.exports = async function (ctx) {
  const out = process.env.W3IR_OUT || path.join(__dirname, 'shots');
  fs.mkdirSync(out, { recursive: true });
  const report = {};
  const w = [...ctx.windows][0];
  await sleep(2500);
  const capture = async (name, wc) => {
    try {
      if (!wc || wc.isDestroyed()) return;
      fs.writeFileSync(path.join(out, name + '.png'), (await wc.capturePage()).toPNG());
      report[name] = await wc.executeJavaScript(AUDIT_JS).catch(e => ({ error: e.message }));
    } catch (e) { report[name] = { error: e.message }; }
  };
  for (const theme of ['dark', 'light']) {
    nativeTheme.themeSource = theme;
    for (const [width, height] of SIZES) {
      w.win.setContentSize(width, height);
      await sleep(500);
      const tag = `${theme}-${width}`;
      for (const p of PAGES) {
        w.exec('openPage', p);
        await sleep(p === 'wallet' || p === 'dashboard' ? 2000 : 1200);
        await capture(`${tag}-page-${p}`, w.wc());
      }
      await capture(`${tag}-chrome`, w.chrome);
      for (const [cmd, arg, name] of [['menu', null, 'menu'], ['palette', 'all', 'palette'], ['shieldInfo', null, 'shield'], ['siteInfo', null, 'site']]) {
        try { await w.exec(cmd, arg); } catch { /* панель недоступна на цій сторінці */ }
        await sleep(800);
        if (w.overlayType) await capture(`${tag}-overlay-${name}`, w.overlay.webContents);
        w.closeOverlay();
        await sleep(300);
      }
      for (const side of ['notes', 'tools']) {
        w.exec('sideToggle', side);
        await sleep(800);
        await capture(`${tag}-side-${side}`, w.chrome);
        w.exec('sideToggle', side);
        await sleep(300);
      }
    }
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 1));
  app.quit();
};
