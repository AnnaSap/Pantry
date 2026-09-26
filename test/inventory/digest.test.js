import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compose, digestItems } from '../../lib/inventory/digest.js';
import { TEST_URL, freshDb } from '../helpers/db.js';

const skip = !TEST_URL && 'TEST_POSTGRES_URL not set';

const rows = [
  { name: 'חלב', min: 1, baseline: 2, qty: 0, unit: '', category: 'dairy', missing: true },
  { name: 'ביצים', min: 1, baseline: 2, qty: 2, unit: 'תבנית', category: 'dairy', missing: false },
  { name: 'עגבניות', min: 1, baseline: 3, qty: 1, unit: '', category: 'produce', missing: false },
];

test('compose: a check list marks what is missing, groups by category and links the app', () => {
  const m = compose('daily', rows, 4, 'https://p.example');
  assert.equal(m.subject, 'בדיקה יומית · מקרר ומקפיא · חוסר אחד');
  assert.match(m.text, /✗ חלב \(יש 0 מתוך 2 · סף 1\) — חסר/);
  assert.match(m.text, /☐ ביצים \(יש 2 מתוך 2 תבנית · סף 1\)/);
  assert.ok(m.text.indexOf('ירקות ופירות') < m.text.indexOf('חלבי וביצים'), 'category display order');
  assert.match(m.text, /ברשימת הקניות כרגע: 4 פריטים/);
  assert.match(m.html, /href="https:\/\/p\.example"/);
});

test('compose: the shopping list says how many to buy and skips the missing marks', () => {
  const m = compose('cart', rows.filter(r => r.missing), 1, '');
  assert.equal(m.subject, 'רשימת קניות · פריט אחד לקנייה');
  assert.match(m.text, /☐ חלב \(לקנות 2\)/);
  assert.doesNotMatch(m.text, /חסר|ברשימת הקניות כרגע/);
  assert.doesNotMatch(m.html, /<a href/);
});

test('compose escapes item names in the HTML', () => {
  const m = compose('cart', [{ ...rows[0], name: '<b>x</b>' }], 1, '');
  assert.match(m.html, /&lt;b&gt;x&lt;\/b&gt;/);
});

test('digestItems: a level lists its own items, the cart lists what is under its threshold', { skip }, async () => {
  const sql = await freshDb();
  try {
    let n = 0;
    for (const [id, qty, level] of [['a', 0, 'daily'], ['b', 3, 'daily'], ['c', 0, 'weekly']]) {
      await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order)
                values (${id}, ${id}, 1, 3, ${qty}, '', ${level}, ${level === 'daily' ? 'dairy' : 'food'}, ${n++})`;
    }
    const daily = await digestItems(sql, 'daily');
    assert.deepEqual(daily.items.map(i => [i.name, i.missing]), [['a', true], ['b', false]]);
    assert.equal(daily.count, 2);
    const cart = await digestItems(sql, 'cart');
    assert.deepEqual(cart.items.map(i => i.name), ['a', 'c']);
  } finally { await sql.end(); }
});
