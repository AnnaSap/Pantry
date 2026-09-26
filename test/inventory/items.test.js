import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readState, touch, addItem, setCategory, setWeight, dropItem } from '../../lib/inventory/items.js';
import { DEFAULTS, seed, seedIfEmpty } from '../../lib/inventory/seed.js';
import { CATEGORIES, categoryById } from '../../lib/inventory/catalog.js';
import { InventoryError } from '../../lib/inventory/quantities.js';
import { TEST_URL, freshDb } from '../helpers/db.js';

const skip = !TEST_URL && 'TEST_POSTGRES_URL not set';

test('the default list names only known categories, once each', () => {
  for (const [name, min, , category] of DEFAULTS) {
    assert.ok(categoryById(category), `${name}: ${category}`);
    assert.ok(min >= 1, name);
  }
  const names = DEFAULTS.map(([name]) => name.toLowerCase());
  assert.equal(new Set(names).size, names.length);
});

test('seedIfEmpty fills an empty pantry once; seed resets it and the check stamps', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedIfEmpty(sql);
    let state = await readState(sql);
    assert.equal(state.items.length, DEFAULTS.length);
    assert.ok(state.items.every(i => !i.missing && i.qty === i.baseline), 'the default list starts fully stocked');
    assert.deepEqual(state.categories, CATEGORIES);

    await dropItem(sql, state.items[0].id);
    await touch(sql, 'daily');
    await seedIfEmpty(sql);
    state = await readState(sql);
    assert.equal(state.items.length, DEFAULTS.length - 1, 'not empty → left alone');
    assert.ok(state.checks.daily);

    await seed(sql);
    state = await readState(sql);
    assert.equal(state.items.length, DEFAULTS.length);
    assert.deepEqual(state.checks, {});
  } finally { await sql.end(); }
});

test('addItem: fully stocked, level from the category, duplicates by name answered with the existing row', { skip }, async () => {
  const sql = await freshDb();
  try {
    const { added } = await addItem(sql, { name: '  שמן   זית ', category: 'food' });
    let [item] = (await readState(sql)).items;
    assert.equal(item.id, added);
    assert.deepEqual([item.name, item.level, item.min, item.baseline, item.qty, item.missing], ['שמן זית', 'weekly', 2, 4, 4, false]);

    const { existing } = await addItem(sql, { name: 'שמן זית', category: 'dairy' });
    assert.deepEqual(existing, { name: 'שמן זית', level: 'weekly', category: 'food' });
    assert.deepEqual(await addItem(sql, { name: '   ', category: 'food' }), {});
    await assert.rejects(addItem(sql, { name: 'x', category: 'nope' }), e => e instanceof InventoryError && e.code === 'unknown category');

    const { added: tomatoes } = await addItem(sql, { name: 'עגבניות', category: 'produce' });
    item = (await readState(sql)).items.find(i => i.id === tomatoes);
    assert.equal(item.unitWeightG, 130, 'default unit weight from the produce table');
  } finally { await sql.end(); }
});

test('setCategory moves the item to that category\'s list; setWeight validates; dropItem deletes', { skip }, async () => {
  const sql = await freshDb();
  try {
    const { added: id } = await addItem(sql, { name: 'חומוס', category: 'food' });
    await setCategory(sql, id, 'dairy');
    let [item] = (await readState(sql)).items;
    assert.deepEqual([item.category, item.level], ['dairy', 'daily']);
    await assert.rejects(setCategory(sql, id, 'nope'), e => e.code === 'unknown category');

    await setWeight(sql, id, '250.4');
    [item] = (await readState(sql)).items;
    assert.equal(item.unitWeightG, 250);
    await setWeight(sql, id, '');
    [item] = (await readState(sql)).items;
    assert.equal(item.unitWeightG, null);
    for (const bad of [0, -5, 50001, 'abc']) {
      await assert.rejects(setWeight(sql, id, bad), e => e instanceof InventoryError && e.code === 'bad weight', String(bad));
    }

    await dropItem(sql, id);
    assert.equal((await readState(sql)).items.length, 0);
  } finally { await sql.end(); }
});
