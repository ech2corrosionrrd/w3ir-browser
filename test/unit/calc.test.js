'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const calc = require('../../ui/calc');
const units = require('../../ui/units');

test('калькулятор: дії, ділення на нуль, відсоток і скидання', () => {
  let s = calc.start();
  for (const k of ['1', '2', '+', '3', '=']) s = calc.press(s, k);
  assert.equal(s.display, '15');
  s = calc.press(s, '/');
  s = calc.press(s, '0');
  s = calc.press(s, '=');
  assert.equal(s.err, true);
  for (const k of ['+', 'sign', '%', 'back']) assert.equal(calc.press(s, k).err, true);
  const recovered = calc.press(s, '7');
  assert.equal(recovered.err, false);
  assert.equal(recovered.display, '7');
  s = calc.start();
  for (const k of ['2', '0', '0', '%']) s = calc.press(s, k);
  assert.equal(s.display, '2');
  s = calc.press(calc.start(), 'back');
  assert.equal(s.display, '0');
  s = calc.start();
  for (const k of ['1', '.', '5', '0']) s = calc.press(s, k);
  s = calc.press(s, 'sign');
  assert.equal(s.display, '-1.50');
  s = calc.press(s, 'ac');
  assert.equal(s.display, '0');
});

test('одиниці: довжина, маса і температура', () => {
  assert.equal(units.convert('length', 'km', 'm', 1.5), 1500);
  assert.ok(Math.abs(units.convert('mass', 'lb', 'kg', 1) - 0.45359237) < 1e-9);
  assert.equal(units.convert('temp', 'c', 'f', 0), 32);
  assert.equal(units.convert('temp', 'k', 'c', 273.15), 0);
  assert.equal(units.convert('length', 'nope', 'm', 1), null);
});
