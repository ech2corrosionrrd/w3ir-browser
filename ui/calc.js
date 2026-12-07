'use strict';
// Калькулятор бічної панелі. Без eval: лише цифри й чотири дії.
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.w3irCalc = api;
})(function () {
  const OPS = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => (b === 0 ? null : a / b) };

  function format(n) {
    if (!Number.isFinite(n)) return null;
    if (Object.is(n, -0)) n = 0;
    const abs = Math.abs(n);
    let s;
    if (abs !== 0 && (abs >= 1e12 || abs < 1e-9)) s = n.toExponential(6);
    else s = String(Math.round(n * 1e10) / 1e10);
    if (s.length > 14) s = Number(n).toPrecision(10);
    return s.replace(/(\.\d*?)0+($|e)/, '$1$2').replace(/\.$/, '');
  }

  function start() { return { display: '0', acc: null, op: null, fresh: true, err: false }; }

  function press(state, key) {
    if (key === 'ac') return start();
    if (state.err) {
      if (/^[0-9]$/.test(key) || key === '.') return press(start(), key);
      return state;
    }
    const s = { ...state, err: false };
    if (key === 'back') {
      if (s.fresh) return s;
      const next = s.display.length > 1 ? s.display.slice(0, -1) : '0';
      s.display = next === '-' ? '0' : next;
      return s;
    }
    if (/^[0-9]$/.test(key) || key === '.') {
      if (s.fresh) { s.display = key === '.' ? '0.' : key; s.fresh = false; return s; }
      if (key === '.' && s.display.includes('.')) return s;
      if (s.display.replace('-', '').replace('.', '').length >= 12) return s;
      s.display = s.display === '0' && key !== '.' ? key : s.display + key;
      return s;
    }
    if (key === 'sign') {
      if (s.display === '0') return s;
      s.display = s.display.startsWith('-') ? s.display.slice(1) : '-' + s.display;
      if (!s.fresh && s.display === '0') s.display = '0';
      return s;
    }
    if (key === '%') {
      const v = Number(s.display);
      const n = s.op && s.acc != null ? s.acc * (v / 100) : v / 100;
      const shown = format(n);
      if (shown == null) return { display: '0', acc: null, op: null, fresh: true, err: true };
      s.display = shown;
      s.fresh = true;
      return s;
    }
    if (OPS[key] || key === '=') {
      const v = Number(s.display);
      if (!Number.isFinite(v)) return { display: '0', acc: null, op: null, fresh: true, err: true };
      if (s.op && s.acc != null && !s.fresh) {
        const r = OPS[s.op](s.acc, v);
        const shown = r == null ? null : format(r);
        if (shown == null) return { display: '0', acc: null, op: null, fresh: true, err: true };
        s.acc = r;
        s.display = shown;
      } else s.acc = v;
      s.op = key === '=' ? null : key;
      s.fresh = true;
      return s;
    }
    return s;
  }

  return { start, press, format };
});
