'use strict';
// Перетворення одиниць без мережі. Температура рахується окремо.
(function (factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.w3irUnits = api;
})(function () {
  const TABLES = {
    length: { m: 1, km: 1000, cm: 0.01, mm: 0.001, mi: 1609.344, ft: 0.3048, in: 0.0254 },
    mass: { kg: 1, g: 0.001, t: 1000, lb: 0.45359237, oz: 0.028349523125 },
  };

  function convert(kind, from, to, value) {
    if (!Number.isFinite(value)) return null;
    if (kind === 'temp') return temp(from, to, value);
    const table = TABLES[kind];
    if (!table || !table[from] || !table[to]) return null;
    return value * table[from] / table[to];
  }

  function temp(from, to, value) {
    let c;
    if (from === 'c') c = value;
    else if (from === 'f') c = (value - 32) * 5 / 9;
    else if (from === 'k') c = value - 273.15;
    else return null;
    if (to === 'c') return c;
    if (to === 'f') return c * 9 / 5 + 32;
    if (to === 'k') return c + 273.15;
    return null;
  }

  return { TABLES, convert };
});
