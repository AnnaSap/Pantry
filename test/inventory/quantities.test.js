import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import { migrate } from '../../db/migrate.js';
import { TEST_URL, freshDb } from '../helpers/db.js';
import { isMissing, cartQty, cartOf, readItems, count, purchase, purchaseMany, setThreshold, setBaseline, InventoryError } from '../../lib/inventory/quantities.js';

const skip = !TEST_URL && 'TEST_POSTGRES_URL not set';

async function seed(sql, rows) {
  let n = 0;
  for (const r of rows) {
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order)
              values (${r.id}, ${r.name}, ${r.min ?? 1}, ${r.baseline ?? 3}, ${r.qty ?? 0}, '', 'daily', 'produce', ${n++})`;
  }
}
const get = async (sql, id) => (await readItems(sql)).find(i => i.id === id);

test('the pure rules: missing is qty < threshold, the cart asks for baseline − qty', () => {
  assert.equal(isMissing({ qty: 1, min: 2 }), true);
  assert.equal(isMissing({ qty: 2, min: 2 }), false);
  assert.equal(isMissing({ qty: 0, min_qty: 1 }), true, 'also on raw rows');
  assert.equal(cartQty({ qty: 1, baseline: 4 }), 3);
  assert.equal(cartQty({ qty: 5, baseline: 4 }), 0);
  assert.deepEqual(cartOf([{ id: 'a', qty: 0, min: 1, baseline: 2 }, { id: 'b', qty: 2, min: 1, baseline: 2 }]).map(i => [i.id, i.buy]), [['a', 2]]);
});

test('reducing quantity below the threshold puts the item in the cart with baseline − quantity; raising it takes it out', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seed(sql, [{ id: 'milk', name: 'חלב', min: 2, baseline: 4, qty: 2 }]);
    assert.equal((await get(sql, 'milk')).missing, false);
    assert.equal(await count(sql, 'milk', -1), 'daily');
    let it = await get(sql, 'milk');
    assert.deepEqual([it.qty, it.missing, cartQty(it)], [1, true, 3]);

    await count(sql, 'milk', -1);
    it = await get(sql, 'milk');
    assert.deepEqual([it.qty, cartQty(it)], [0, 4], 'keeps dropping → the cart asks for more');
    await count(sql, 'milk', -1);
    assert.equal((await get(sql, 'milk')).qty, 0, 'never under zero');

    // Found another one, then one more: the cart asks for less, then the item leaves it.
    await count(sql, 'milk', +1);
    it = await get(sql, 'milk');
    assert.deepEqual([it.qty, it.missing, cartQty(it)], [1, true, 3]);
    await count(sql, 'milk', +1);
    it = await get(sql, 'milk');
    assert.deepEqual([it.qty, it.missing], [2, false]);
    assert.equal(await count(sql, 'nope', 1), null);
  } finally { await sql.end(); }
});

test('a partial purchase keeps the item in the cart; a full one takes it out; buying more than asked is fine', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seed(sql, [{ id: 'eggs', name: 'ביצים', min: 2, baseline: 4, qty: 0 }]);
    assert.equal(await purchase(sql, 'eggs', 1), 1);
    let it = await get(sql, 'eggs');
    assert.deepEqual([it.qty, it.missing, cartQty(it)], [1, true, 3]);
    await purchase(sql, 'eggs', 3);
    it = await get(sql, 'eggs');
    assert.deepEqual([it.qty, it.missing], [4, false]);
    await purchase(sql, 'eggs', 2);
    assert.equal((await get(sql, 'eggs')).qty, 6, 'stock may exceed the baseline');
    await purchase(sql, 'eggs', 0);
    assert.equal((await get(sql, 'eggs')).qty, 6);
    await assert.rejects(purchase(sql, 'eggs', -1), e => e instanceof InventoryError && e.code === 'bad_number');
    await assert.rejects(purchase(sql, 'eggs', 1.5), e => e.code === 'bad_number');
    await assert.rejects(purchase(sql, 'nope', 1), e => e.code === 'unknown_item' && e.status === 404);
  } finally { await sql.end(); }
});

test('"bought everything": defaults raise every cart item to its baseline; an edited row uses its own amount', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seed(sql, [
      { id: 'a', name: 'א', min: 2, baseline: 5, qty: 1 }, { id: 'b', name: 'ב', min: 1, baseline: 3, qty: 0 },
      { id: 'c', name: 'ג', min: 1, baseline: 2, qty: 0 }, { id: 'full', name: 'מלא', min: 1, baseline: 2, qty: 2 },
    ]);
    const cart = cartOf(await readItems(sql));
    assert.deepEqual(cart.map(i => [i.id, i.buy]), [['a', 4], ['b', 3], ['c', 2]]);

    // One row edited down: that item stays in the cart, the others reach their baseline.
    const applied = await purchaseMany(sql, cart.map(i => ({ id: i.id, amount: i.id === 'b' ? 1 : i.buy, edited: i.id === 'b' })));
    assert.equal(applied, 3);
    const items = await readItems(sql);
    assert.deepEqual(items.map(i => [i.id, i.qty, i.missing]), [['a', 5, false], ['b', 1, false], ['c', 2, false], ['full', 2, false]]);
    assert.deepEqual(cartOf(items), []);

    // Everything at its default → every item exactly at its baseline, cart empty.
    await sql`update items set qty = 0 where id in ('a', 'b', 'c')`;
    const again = cartOf(await readItems(sql));
    await purchaseMany(sql, again.map(i => ({ id: i.id, amount: i.buy })));
    assert.deepEqual((await readItems(sql)).map(i => [i.id, i.qty]), [['a', 5], ['b', 3], ['c', 2], ['full', 2]]);
    assert.deepEqual(cartOf(await readItems(sql)), []);

    // A second confirmation of the same cart (defaults) adds nothing: the items already left it.
    assert.equal(await purchaseMany(sql, again.map(i => ({ id: i.id, amount: i.buy }))), 0);
    assert.deepEqual((await readItems(sql)).map(i => i.qty), [5, 3, 2, 2]);
    // …unless an amount was typed by hand.
    assert.equal(await purchaseMany(sql, [{ id: 'a', amount: 1, edited: true }]), 1);
    assert.equal((await get(sql, 'a')).qty, 6);

    await assert.rejects(purchaseMany(sql, [{ id: 'a', amount: -2, edited: true }]), e => e.code === 'bad_number');
    assert.equal((await get(sql, 'a')).qty, 6, 'a bad row rejects the whole batch');
    assert.equal(await purchaseMany(sql, []), 0);
  } finally { await sql.end(); }
});

test('threshold and baseline: refused when they would cross, and the count is never touched', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seed(sql, [{ id: 'rice', name: 'אורז', min: 2, baseline: 4, qty: 3 }]);
    await assert.rejects(setBaseline(sql, 'rice', 1), e => e.code === 'baseline_below_threshold' && /לסף \(2\)/.test(e.message));
    await assert.rejects(setThreshold(sql, 'rice', 5), e => e.code === 'threshold_above_baseline' && /הבייסליין \(4\)/.test(e.message));
    assert.equal(await setThreshold(sql, 'rice', 4), 4, 'equal is allowed');
    assert.equal(await setBaseline(sql, 'rice', 4), 4);
    await assert.rejects(setBaseline(sql, 'rice', 3), e => e.code === 'baseline_below_threshold');
    await setThreshold(sql, 'rice', 1);
    await setBaseline(sql, 'rice', 1);
    await assert.rejects(setThreshold(sql, 'rice', 0), e => e.code === 'bad_number');
    const it = await get(sql, 'rice');
    assert.deepEqual([it.min, it.baseline, it.qty], [1, 1, 3], 'the count was never touched');
    await assert.rejects(setThreshold(sql, 'nope', 1), e => e.status === 404);

    // The database refuses the invariant on its own too.
    await assert.rejects(sql`update items set baseline_qty = 0 where id = 'rice'`, e => e.code === '23514');
    await assert.rejects(sql`update items set qty = -1 where id = 'rice'`, e => e.code === '23514');
  } finally { await sql.end(); }
});

test('migration 0005 drops the flag, keeps hand-marked items on the list, and adds the constraints', { skip }, async () => {
  const sql = postgres(TEST_URL, { prepare: false, max: 2, onnotice: () => {} });
  try {
    await sql`drop schema public cascade`; await sql`create schema public`;
    for (const f of ['0001_baseline.sql', '0002_concrete_items.sql', '0003_ordering.sql', '0004_auto_pins.sql']) {
      await sql.unsafe(await readFile(new URL('../../db/migrations/' + f, import.meta.url), 'utf8'));
    }
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, missing, sort_order) values
              ('h', 'שמן', 1, 2, 2, '', 'weekly', 'food', true, 1),     -- marked by hand while fully stocked
              ('m', 'חלב', 1, 2, 0, '', 'daily', 'dairy', true, 2),      -- really missing
              ('ok', 'סוכר', 2, 4, 4, '', 'weekly', 'food', false, 3),
              ('bad', 'ישן', 3, 1, 2, '', 'weekly', 'food', false, 4)`;  // predates the clamping
    assert.equal((await migrate(sql, { log: () => {} }))[0], '0005_derived_missing.sql', 'the next migration to apply is 0005 (later ones follow)');
    const cols = (await sql`select column_name from information_schema.columns where table_name = 'items'`).map(r => r.column_name);
    assert.ok(!cols.includes('missing'));
    const rows = Object.fromEntries((await readItems(sql)).map(i => [i.id, i]));
    assert.deepEqual([rows.h.qty, rows.h.missing], [0, true], 'one under its threshold, still on the list');
    assert.deepEqual([rows.m.qty, rows.m.missing], [0, true]);
    assert.deepEqual([rows.ok.qty, rows.ok.missing], [4, false]);
    assert.deepEqual([rows.bad.min, rows.bad.baseline], [3, 3], 'old data brought in line before the constraint');
    await assert.rejects(sql`insert into items (id, name, min_qty, baseline_qty, qty, level, category) values ('x', 'x', 2, 1, 0, 'daily', 'produce')`, e => e.code === '23514');
    assert.deepEqual(await migrate(sql, { log: () => {} }), [], 'applies once');
  } finally { await sql.end(); }
});
