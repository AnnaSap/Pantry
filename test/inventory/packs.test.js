import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_PACK_SIZES, defaultPackSize, toPacks, packNote } from '../../lib/inventory/packs.js';

test('toPacks rounds up to whole packs and never under-buys', () => {
  assert.equal(toPacks(12, 12), 1);
  assert.equal(toPacks(6, 12), 1);
  assert.equal(toPacks(13, 12), 2);
  assert.equal(toPacks(30, 30), 1);
  assert.equal(toPacks(31, 30), 2);
  assert.equal(toPacks(0, 12), 0);
});

test('toPacks leaves the units alone without a pack size', () => {
  assert.equal(toPacks(3, null), 3);
  assert.equal(toPacks(3, undefined), 3);
  assert.equal(toPacks(3, 1), 3);
});

test('defaultPackSize knows eggs and toilet paper only', () => {
  assert.equal(defaultPackSize('ביצים'), 12);
  assert.equal(defaultPackSize(' ביצה '), 12);
  assert.equal(defaultPackSize('נייר טואלט'), 30);
  assert.equal(defaultPackSize('יוגורט'), null);
  assert.equal(defaultPackSize('נייר סופג'), null);
});

test('packNote says what was ordered', () => {
  assert.equal(packNote(12, 12, 1), '12 יח׳ → 1 אריזה של 12');
  assert.equal(packNote(13, 12, 2), '13 יח׳ → 2 אריזות של 12');
});

test('the SQL backfill in 0007_pack_size.sql carries exactly the same defaults', async () => {
  const sql = await readFile(new URL('../../db/migrations/0007_pack_size.sql', import.meta.url), 'utf8');
  const inSql = new Map([...sql.matchAll(/\('([^']+)', (\d+)\)/g)].map(m => [m[1], Number(m[2])]));
  const inJs = new Map(DEFAULT_PACK_SIZES.flatMap(([names, size]) => names.map(n => [n, size])));
  assert.deepEqual(inSql, inJs);
});
