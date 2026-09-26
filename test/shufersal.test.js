import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import shufersal, { mapProduct, GUEST_NOTE } from '../lib/providers/shufersal.js';

const fixture = async name => JSON.parse(await readFile(new URL(`./fixtures/shufersal/${name}`, import.meta.url), 'utf8'));
const stub = (routes, calls = []) => async (url, init) => {
  const u = String(url);
  calls.push({ url: u, init });
  const hit = routes.find(([k]) => u.includes(encodeURIComponent(k)) || u.includes(k));
  if (!hit) return { ok: false, status: 404, text: async () => 'no route for ' + u };
  return { ok: true, status: 200, text: async () => JSON.stringify(typeof hit[1] === 'function' ? hit[1](u) : hit[1]) };
};

test('shufersal: search maps the Hybris result shape', async () => {
  const milk = await fixture('search-milk.json');
  const calls = [];
  const out = await shufersal.search('חלב 3%', { limit: 5, fetchFn: stub([['q=', milk]], calls) });
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, '/online/he/search/results');
  assert.deepEqual([u.searchParams.get('q'), u.searchParams.get('limit')], ['חלב 3%', '5']);
  assert.equal(out.length, 5);
  assert.deepEqual([out[0].productId, out[0].name, out[0].price, out[0].inStock, out[0].soldBy, out[0].meta.sku, out[0].meta.categories], ['P_42411', 'חלב 3% בבקבוק', 7.35, true, 'unit', '42411', ['מוצרים בפיקוח']]);
});

test('shufersal: weight products carry the 500 g step; out of stock is honoured', async () => {
  const tom = await fixture('search-tomatoes.json');
  const byWeight = tom.results.find(r => r.sellingMethod.code === 'BY_WEIGHT');
  const p = mapProduct(byWeight);
  assert.deepEqual([p.name, p.soldBy, p.weightStepKg, p.price], ['עגבניה', 'weight', 0.5, 6.9]);
  assert.equal(mapProduct({ ...byWeight, stock: { stockLevelStatus: { code: 'outOfStock' } } }).inStock, false);
  assert.equal(mapProduct({ code: 'X', name: 'x', price: { value: 1 } }).inStock, true, 'no stock block means in stock');
});

test('shufersal: guest session, catalog-priced cart, account not implemented', async () => {
  const guest = await shufersal.login({ user: '', pass: '' }, await shufersal.resolveDelivery({ city: 'x' }));
  assert.deepEqual([guest.guest, guest.branchName, guest.note], [true, 'שופרסל אונליין', GUEST_NOTE]);
  await assert.rejects(shufersal.login({ user: 'a', pass: 'b' }), e => e.code === 'not_implemented');

  const milk = await fixture('search-milk.json');
  const calls = [];
  const cart = await shufersal.setCart(guest, [
    { productId: 'P_42411', name: 'חלב 3% בבקבוק', qty: 2, soldBy: 'unit', meta: { sku: '42411' } },
    { productId: 'P_nope', name: 'אין', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn: stub([['q=42411', milk], ['q=', { results: [] }]], calls) });
  assert.equal(new URL(calls[0].url).searchParams.get('q'), '42411', 'looked up by sku');
  assert.deepEqual([cart.cartId, cart.subtotal, cart.deliveryFee, cart.raw.catalogOnly], [null, 14.7, null, true]);
  assert.deepEqual([cart.lines[0].lineTotal, cart.lines[0].inStock], [14.7, true]);
  assert.deepEqual([cart.lines[1].inStock, cart.lines[1].note], [false, 'לא נמצא בקטלוג']);
});
