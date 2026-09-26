import { test } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { migrate } from '../db/migrate.js';
import { TEST_URL } from './helpers/db.js';

test('migrations apply once, in order, and the concrete-items split keeps the numbers', { skip: !TEST_URL && 'TEST_POSTGRES_URL not set' }, async () => {
  const sql = postgres(TEST_URL, { prepare: false, max: 2, onnotice: () => {} });
  try {
    await sql`drop schema public cascade`;
    await sql`create schema public`;
    const first = await migrate(sql, { log: () => {} });
    assert.ok(first.length >= 3);
    assert.deepEqual(first, [...first].sort());

    // Re-running is a no-op, and pasting a file by hand records it too.
    assert.deepEqual(await migrate(sql, { log: () => {} }), []);
    const rows = await sql`select name from schema_migrations order by name`;
    assert.deepEqual(rows.map(r => r.name), first);

    // The split: seed the OLD baseline rows on a fresh schema and re-run 0002's body.
    await sql`delete from items`;
    const old = [['פירות', 'produce', 'daily', 1, 'סוג', false], ['תבלינים', 'food', 'weekly', 2, '', true],
                 ['לחם (מקפיא)', 'frozen', 'daily', 2, '', false], ['שלי', 'food', 'weekly', 1, '', false],
                 ['קפה', 'food', 'weekly', 3, '', false], ['קפה / תה', 'food', 'weekly', 2, '', false]];
    let n = 0;
    for (const [name, category, level, min, unit, missing] of old) {
      await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, missing, sort_order)
                values (${'o' + n}, ${name}, ${min}, ${min * 2}, ${missing ? 0 : min * 2}, ${unit}, ${level}, ${category}, ${missing}, ${n++})`;
    }
    const { readFile } = await import('node:fs/promises');
    await sql.unsafe(await readFile(new URL('../db/migrations/0002_concrete_items.sql', import.meta.url), 'utf8'));
    await sql.unsafe(await readFile(new URL('../db/migrations/0003_ordering.sql', import.meta.url), 'utf8'));

    const items = Object.fromEntries((await sql`select * from items`).map(r => [r.name, r]));
    assert.ok(!items['פירות'] && !items['תבלינים'] && !items['לחם (מקפיא)'], 'category rows are gone');
    assert.deepEqual([items['תפוחים'].category, items['תפוחים'].min_qty, items['תפוחים'].unit_weight_g], ['produce', 1, 180]);
    assert.deepEqual([items['מלח'].min_qty, items['מלח'].qty, items['מלח'].missing], [2, 0, true]);
    assert.equal(items['לחם'].category, 'frozen');
    assert.equal(items['קפה'].min_qty, 3, 'an existing name is not overwritten');
    assert.equal(items['תה'].min_qty, 2, 'the sibling still comes from the old pair');
    assert.ok(!items['קפה / תה'], 'the old pair is gone');
    assert.equal(items['שלי'].min_qty, 1, 'household items untouched');
  } finally {
    await sql.end();
  }
});
