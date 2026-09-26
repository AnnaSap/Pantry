import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import hazihinam, { mapProduct, GUEST_NOTE } from '../lib/providers/hazihinam.js';

const fixture = async name => JSON.parse(await readFile(new URL(`./fixtures/hazihinam/${name}`, import.meta.url), 'utf8'));
const stub = (routes, calls = []) => async (url, init) => {
  const u = String(url);
  calls.push({ url: u, init });
  const hit = routes.find(([k]) => u.includes(k));
  if (!hit) return { ok: false, status: 404, text: async () => 'no route for ' + u };
  const body = typeof hit[1] === 'function' ? hit[1](u, init) : hit[1];
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};
const init = { IsOK: true, Results: { AnonymousToken: { access_token: 'ANON', token_type: 'Bearer', expires_in: 172800 } } };

test('hazihinam: search takes an anonymous token and maps items (weighable → kg with the site step)', async () => {
  const milk = await fixture('search-milk.json');
  const calls = [];
  const out = await hazihinam.search('חלב 3%', { limit: 4, fetchFn: stub([['general/init', init], ['item/getItemsBySearch', milk]], calls) });
  const s = calls.find(c => c.url.includes('getItemsBySearch'));
  assert.equal(s.init.headers.authorization, 'Bearer ANON');
  assert.deepEqual(JSON.parse(s.init.body), { Paging: { Page: 1, PageSize: 4 }, Object: { SearchPhrase: 'חלב 3%', SearchPhrases: null, ItemGroupping: 0 } });
  assert.deepEqual([out[0].productId, out[0].name, out[0].price, out[0].inStock, out[0].soldBy, out[0].meta.barcode, out[0].meta.categories],
    ['5586', 'חלב יטבתה 3% מועשר בסידן ובויטמין D - בקבוק 2 ליטר', 18.6, true, 'unit', '7290003029815', ['מוצרי חלב וביצים', 'חלב ומשקאות חלב']]);
  const tom = mapProduct({ Id: 277890, Name: 'עגבניה', IsShakil: true, Price_NET: 7.9, IsInStock: true, CategoryName: 'פירות וירקות', ItemQuantityTypes: { Types: [{ Type: 2, Interval: 0.5 }, { Type: 1, Interval: 1 }] } });
  assert.deepEqual([tom.soldBy, tom.weightStepKg], ['weight', 0.5]);
  const pack = mapProduct({ Id: 1, Name: 'מארז', IsShakil: true, Price_NET: 14.9, ItemQuantityTypes: { Types: [{ Type: 1, Interval: 1 }] } });
  assert.equal(pack.soldBy, 'unit', 'weighable but sold in units only');
});

test('hazihinam: a guest cart is filled item by item and priced from the cart and its summary', async () => {
  const guest = await hazihinam.login({ user: '', pass: '' }, null, { fetchFn: stub([['general/init', init]]) });
  assert.deepEqual([guest.guest, guest.anonToken, guest.note], [true, 'ANON', GUEST_NOTE]);
  await assert.rejects(hazihinam.login({ user: 'a', pass: 'b' }), e => e.code === 'not_implemented');

  const added = [];
  const calls = [];
  const fetchFn = stub([
    ['item/addItemToCart', (u, i) => { const o = JSON.parse(i.body).Object; if (o.ItemId === 999) return { IsOK: false, ErrorResponse: { ErrorDescription: 'פריט לא קיים' } }; added.push(o); return { IsOK: true, Results: {} }; }],
    ['item/getItemsInCart', { IsOK: true, Results: { CartItemsCount: 2, CartItems: { Items: [
      { Id: 330382, Name: 'חלב 3% בקרטון', Price_NET: 14.7, IsInStock: true, Cart: { Quantity: 2, ItemQuantityType: 1 } },
      { Id: 277890, Name: 'עגבניה', Price_NET: 7.9, IsShakil: true, IsInStock: true, ItemQuantityTypes: { Types: [{ Type: 2, Interval: 0.5 }] }, Cart: { Quantity: 0.5, ItemQuantityType: 2 } },
    ], Categories: [] } } }],
    ['order/cartSummary', { IsOK: true, Results: { CartSummary: { Price_NET_TOTAL: 33.35, Price_Shipping: 35.9, Price_Savings: 0, Price_Order_Total: 69.25, Minimum_Cart_Price_NET: 499.9 } } }],
  ], calls);
  const cart = await hazihinam.setCart(guest, [
    { productId: '330382', name: 'חלב 3% בקרטון', qty: 2, soldBy: 'unit', meta: {} },
    { productId: '277890', name: 'עגבניה', qty: 0.5, soldBy: 'weight', meta: {} },
    { productId: '999', name: 'אין', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  assert.deepEqual(added, [{ ItemId: 330382, Quantity: 2, Type: 1, IsCalculateCart: true }, { ItemId: 277890, Quantity: 0.5, Type: 2, IsCalculateCart: true }]);
  assert.ok(calls.every(c => !c.url.includes('addItemToCart') || c.init.headers.authorization === 'Bearer ANON'));
  assert.deepEqual([cart.subtotal, cart.deliveryFee, cart.total, cart.minOrder], [33.35, 35.9, 69.25, 499.9]);
  assert.deepEqual(cart.lines.map(l => [l.productId, l.qty, l.unitPrice, l.lineTotal, l.inStock]), [['330382', 2, 14.7, 29.4, true], ['277890', 0.5, 7.9, 3.95, true], ['999', 1, null, null, false]]);
  assert.equal(cart.lines[2].note, 'פריט לא קיים');
});
