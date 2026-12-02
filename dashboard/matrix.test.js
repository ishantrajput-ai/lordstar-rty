import assert from 'node:assert/strict';
import test from 'node:test';
import { buildField } from './public/matrix.js';

test('pixel field is deterministic for a seed', () => {
  assert.deepEqual(buildField(40, 12, 7), buildField(40, 12, 7));
  assert.notDeepEqual(buildField(40, 12, 7), buildField(40, 12, 8));
});

test('pixel field thins out toward the top and stays inside the grid', () => {
  const rows = 20;
  const cells = buildField(60, rows);
  const top = cells.filter(cell => cell.r < rows / 3).length;
  const bottom = cells.filter(cell => cell.r >= (rows * 2) / 3).length;
  assert.ok(bottom > top * 4, `bottom ${bottom} should be much denser than top ${top}`);
  assert.ok(cells.every(cell => cell.c >= 0 && cell.c < 60 && cell.r >= 0 && cell.r < rows));
  assert.ok(cells.every(cell => cell.a > 0 && cell.a <= 0.92));
});

test('a few cells are bright, most are dim', () => {
  const cells = buildField(80, 24);
  const bright = cells.filter(cell => cell.a > 0.7).length;
  assert.ok(bright > 0 && bright < cells.length * 0.12);
});
