import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLine, findItem, consumeLine } from '../../lib/inventory/consume.js';
import { adjustMany, readItems } from '../../lib/inventory/quantities.js';
import { TEST_URL, freshDb } from '../helpers/db.js';

const skip = !TEST_URL && 'TEST_POSTGRES_URL not set';

test('parseLine: amounts before or after the name, default 1, commas or newlines', () => {
  assert.deepEqual(parseLine('2 עגבניות, בצל, ביצים 3'), [{ amount: 2, name: 'עגבניות' }, { amount: 1, name: 'בצל' }, { amount: 3, name: 'ביצים' }]);
  assert.deepEqual(parseLine('3x חלב 3%\n חלב 1%  x2 ; 4×גבינה'), [{ amount: 3, name: 'חלב 3%' }, { amount: 2, name: 'חלב 1%' }, { amount: 4, name: 'גבינה' }]);
  assert.deepEqual(parseLine('  , 0 בצל, '), []);
  assert.deepEqual(parseLine(''), []);
});

const items = [
  { id: 'tom', name: 'עגבניות', qty: 5 }, { id: 'cherry', name: 'עגבניות שרי', qty: 2 }, { id: 'paste', name: 'רסק עגבניות', qty: 3 },
  { id: 'milk3', name: 'חלב 3%', qty: 2 }, { id: 'milk1', name: 'חלב 1%', qty: 1 }, { id: 'onion', name: 'בצל', qty: 4 }, { id: 'green', name: 'בצל ירוק', qty: 1 },
];

test('findItem: exact, then starts-with, then every word, then contains; shortest wins', () => {
  assert.equal(findItem(items, 'עגבניות').id, 'tom');
  assert.equal(findItem(items, 'עגבניות שרי').id, 'cherry');
  assert.equal(findItem(items, 'רסק').id, 'paste', 'starts with');
  assert.equal(findItem(items, 'חלב').id, 'milk3', 'two start with it: the shortest name (tie) — first by length');
  assert.equal(findItem(items, 'חלב 1%').id, 'milk1');
  assert.equal(findItem(items, 'בצל').id, 'onion', 'the exact name beats "בצל ירוק"');
  assert.equal(findItem(items, 'ירוק').id, 'green', 'a word anywhere');
  assert.equal(findItem(items, 'גבניו').id, 'tom', 'a fragment: the shortest name containing it');
  assert.equal(findItem(items, 'קפה'), null);
  assert.equal(findItem(items, ''), null);
});

test('consumeLine takes the typed amounts off the counts, never under zero, and reports what it did', { skip }, async () => {
  const sql = await freshDb();
  try {
    let n = 0;
    for (const [id, name, qty] of [['tom', 'עגבניות', 5], ['onion', 'בצל', 1], ['eggs', 'ביצים', 6], ['green', 'בצל ירוק', 2]]) {
      await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order)
                values (${id}, ${name}, 1, 6, ${qty}, '', ${id === 'eggs' ? 'weekly' : 'daily'}, 'produce', ${n++})`;
    }
    const r = await consumeLine(sql, '2 עגבניות, בצל x3, ביצים 3, קפה, עגבניות');
    assert.deepEqual(r.applied, [{ id: 'tom', name: 'עגבניות', amount: 3 }, { id: 'onion', name: 'בצל', amount: 1 }, { id: 'eggs', name: 'ביצים', amount: 3 }],
      'the same item twice adds up; an onion count of 1 loses only 1');
    assert.deepEqual(r.unmatched, ['קפה']);
    assert.deepEqual(r.levels.sort(), ['daily', 'weekly']);
    const after = Object.fromEntries((await readItems(sql)).map(i => [i.id, i.qty]));
    assert.deepEqual(after, { tom: 2, onion: 0, eggs: 3, green: 2 });

    // Undo = the same amounts back.
    await adjustMany(sql, r.applied.map(a => ({ id: a.id, amount: a.amount })));
    const back = Object.fromEntries((await readItems(sql)).map(i => [i.id, i.qty]));
    assert.deepEqual(back, { tom: 5, onion: 1, eggs: 6, green: 2 });

    assert.deepEqual(await consumeLine(sql, '   '), { applied: [], unmatched: [] });
    const zero = await consumeLine(sql, 'בצל ירוק, בצל ירוק, בצל ירוק');
    assert.deepEqual(zero.applied, [{ id: 'green', name: 'בצל ירוק', amount: 2 }], 'capped at what there was');
  } finally { await sql.end(); }
});
