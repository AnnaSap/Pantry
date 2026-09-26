import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import yochananof, { mapProduct, GUEST_NOTE } from '../lib/providers/yochananof.js';

const fixture = async name => JSON.parse(await readFile(new URL(`./fixtures/yochananof/${name}`, import.meta.url), 'utf8'));
// Answers GraphQL by the operation's first word/field; records store header and variables.
const gqlStub = (answers, calls = []) => async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ store: init.headers.store, query: body.query, variables: body.variables });
  const key = Object.keys(answers).find(k => body.query.includes(k));
  if (!key) return { ok: false, status: 400, text: async () => 'no answer for ' + body.query.slice(0, 40) };
  const data = typeof answers[key] === 'function' ? answers[key](body.variables) : answers[key];
  return { ok: true, status: 200, text: async () => JSON.stringify({ data }) };
};

test('yochananof: search sends the store header and maps products (by_kilo → weight)', async () => {
  const milk = await fixture('search-milk.json');
  const calls = [];
  const out = await yochananof.search('חלב 3%', { limit: 4, delivery: { branchId: 's79' }, fetchFn: gqlStub({ 'products(': milk.data }, calls) });
  assert.deepEqual([calls[0].store, calls[0].variables], ['s79', { q: 'חלב 3%', n: 4 }]);
  assert.equal(out.length, milk.data.products.items.length);
  assert.deepEqual([out[0].productId, out[0].name, out[0].price, out[0].inStock, out[0].soldBy], ['7290003029815', 'חלב 3% בקבוק 2 ליטר', 16.9, true, 'unit']);
  assert.ok(out[0].meta.categories.some(c => /חלב/.test(c)));
  const tom = mapProduct({ sku: '725', name: 'עגבניה', stock_status: 'IN_STOCK', by_kilo: 1, price_range: { minimum_price: { final_price: { value: 6.9 } } }, categories: [{ name: 'ירקות' }] }, 's79');
  assert.deepEqual([tom.soldBy, tom.weightStepKg, tom.price], ['weight', 0.1, 6.9]);
  assert.equal(mapProduct({ sku: 'x', name: 'x', stock_status: 'OUT_OF_STOCK', price_range: {} }, 's79').inStock, false);
});

test('yochananof: resolveDelivery picks the branch carrying the city name', async () => {
  const stores = { availableStores: [{ store_code: 's72', store_name: 'אור יהודה המפעל גדול פיק אפ' }, { store_code: 's79', store_name: 'תל אביב יד אליהו פיק אפ' }, { store_code: 'default', store_name: 'Default Store View' }] };
  const fetchFn = gqlStub({ availableStores: stores });
  const d = await yochananof.resolveDelivery({ city: 'תל אביב', street: 'x', house: '1' }, null, { fetchFn });
  assert.deepEqual([d.branchId, d.branchName, d.note], ['s79', 'תל אביב יד אליהו', '']);
  const none = await yochananof.resolveDelivery({ city: 'אילת', street: 'x', house: '1' }, null, { fetchFn });
  assert.equal(none.branchId, 's79');
  assert.match(none.note, /לא נמצא סניף/);
});

test('yochananof: a guest cart is created and priced by the site; unknown skus become gaps', async () => {
  const guest = await yochananof.login({ user: '', pass: '' }, { branchId: 's79', branchName: 'תל אביב' });
  assert.deepEqual([guest.guest, guest.branchId, guest.note], [true, 's79', GUEST_NOTE]);
  await assert.rejects(yochananof.login({ user: 'a', pass: 'b' }), e => e.code === 'not_implemented');

  const calls = [];
  const fetchFn = gqlStub({
    createEmptyCart: { createEmptyCart: 'CART123' },
    addProductsToCart: v => ({ addProductsToCart: {
      cart: { items: v.items.filter(i => i.sku !== 'nope').map(i => ({ quantity: i.quantity, product: { sku: i.sku, name: 'מוצר ' + i.sku, by_kilo: i.sku === '725' ? 1 : 0 }, prices: { price: { value: i.sku === '725' ? 6.9 : 9 }, row_total: { value: Math.round((i.sku === '725' ? 6.9 : 9) * i.quantity * 100) / 100 } } })),
               prices: { subtotal_excluding_tax: { value: 21.45 }, grand_total: { value: 21.45 } } },
      user_errors: [{ code: 'PRODUCT_NOT_FOUND', message: 'Could not find a product with SKU "nope"' }] } }),
  }, calls);
  const cart = await yochananof.setCart(guest, [
    { productId: '7290019790303', name: 'חלב', qty: 2, soldBy: 'unit', meta: {} },
    { productId: '725', name: 'עגבניה', qty: 0.5, soldBy: 'weight', meta: {} },
    { productId: 'nope', name: 'אין', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  assert.equal(calls[0].store, 's79');
  assert.deepEqual(calls[1].variables, { cartId: 'CART123', items: [{ sku: '7290019790303', quantity: 2 }, { sku: '725', quantity: 0.5 }, { sku: 'nope', quantity: 1 }] });
  assert.deepEqual([cart.cartId, cart.subtotal, cart.deliveryFee], ['CART123', 21.45, null]);
  assert.deepEqual(cart.lines.map(l => [l.productId, l.qty, l.unitPrice, l.lineTotal, l.inStock]), [['7290019790303', 2, 9, 18, true], ['725', 0.5, 6.9, 3.45, true], ['nope', 1, null, null, false]]);
  assert.equal(cart.lines[2].note, 'המוצר לא נמצא');
});
