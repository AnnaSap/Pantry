import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_UNIT_WEIGHTS, defaultUnitWeight, normalizeName, toKg, kgNote } from '../lib/weights.js';

test('toKg rounds up to the weight step and never under-buys', () => {
  assert.equal(toKg(3, 130), 0.4);          // 390 g → 0.4 kg at a 100 g step
  assert.equal(toKg(3, 130, 0.5), 0.5);     // same at a 500 g step
  assert.equal(toKg(1, 100), 0.1);
  assert.equal(toKg(1, 60), 0.1);           // one plum still buys the smallest step
  assert.equal(toKg(2, 1500), 3);           // exact multiples stay exact
  assert.equal(toKg(4, 4000), 16);
  assert.equal(toKg(10, 110, 0.25), 1.25);
});

test('toKg is null without a usable weight or quantity', () => {
  assert.equal(toKg(3, null), null);
  assert.equal(toKg(3, 0), null);
  assert.equal(toKg(0, 130), null);
  assert.equal(toKg(undefined, 130), null);
});

test('toKg treats a bad step as the default 100 g', () => {
  assert.equal(toKg(3, 130, 0), 0.4);
  assert.equal(toKg(3, 130, 'x'), 0.4);
});

test('defaultUnitWeight matches singular and plural, ignores parentheses, is exact otherwise', () => {
  assert.equal(defaultUnitWeight('עגבניות'), 130);
  assert.equal(defaultUnitWeight('עגבנייה'), 130);
  assert.equal(defaultUnitWeight('  מלפפונים '), 110);
  assert.equal(defaultUnitWeight('לימון (טרי)'), 100);
  assert.equal(defaultUnitWeight('עגבניות שרי'), null);   // a different thing, not a tomato
  assert.equal(defaultUnitWeight('חלב'), null);
  assert.equal(defaultUnitWeight(''), null);
});

test('every baseline produce item has a default weight', () => {
  for (const name of ['עגבניות', 'מלפפונים', 'בצל', 'לימון', 'תפוחים', 'בננות', 'תפוזים']) {
    assert.ok(defaultUnitWeight(name) > 0, name);
  }
});

test('normalizeName collapses spaces and drops parentheticals and niqqud', () => {
  assert.equal(normalizeName(' תפוחי   עץ (ירוקים) '), 'תפוחי עץ');
  assert.equal(normalizeName('בָּצָל'), 'בצל');
});

test('the SQL backfill in 0003_ordering.sql carries exactly the same defaults', async () => {
  const sql = await readFile(new URL('../db/migrations/0003_ordering.sql', import.meta.url), 'utf8');
  const block = sql.split('from (values')[1].split(') as v(name, grams)')[0];
  const inSql = new Map([...block.matchAll(/\('([^']+)',\s*(\d+)\)/g)].map(m => [m[1], Number(m[2])]));
  const inJs = new Map();
  for (const [names, g] of DEFAULT_UNIT_WEIGHTS) for (const n of names) inJs.set(n, g);
  assert.deepEqual([...inSql.entries()].sort(), [...inJs.entries()].sort());
});

test('kgNote reads naturally', () => {
  assert.equal(kgNote(3, 130, 0.4), '3 יח׳ × 130 ג׳ ≈ 0.4 ק"ג');
});
