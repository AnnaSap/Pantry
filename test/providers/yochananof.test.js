import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import yochananof, { mapProduct, findBranch, GUEST_NOTE } from '../../lib/providers/yochananof.js';

const fixture = async name => JSON.parse(await readFile(new URL(`../fixtures/yochananof/${name}`, import.meta.url), 'utf8'));
// Answers GraphQL by the operation's first word/field; records store header and variables.
const gqlStub = (answers, calls = []) => async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ store: init.headers.store, auth: init.headers.authorization, query: body.query, variables: body.variables });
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
  const d = await yochananof.resolveDelivery({ city: 'תל אביב', street: 'x', house: '1' }, null, { fetchFn, env: {} });
  assert.deepEqual([d.branchId, d.branchName, d.note], ['s79', 'תל אביב יד אליהו', '']);
  const none = await yochananof.resolveDelivery({ city: 'אילת', street: 'x', house: '1' }, null, { fetchFn, env: {} });
  assert.equal(none.branchId, 's79');
  assert.match(none.note, /לא נמצא סניף/);
});

test('yochananof: PROVIDER_YOCHANANOF_BRANCH picks the branch by code or name, else says why', async () => {
  const list = [{ code: 's72', name: 'אור יהודה המפעל גדול פיק אפ' }, { code: 's79', name: 'תל אביב יד אליהו פיק אפ' }, { code: 's82', name: 'צומת חולון בן צבי פיק אפ' }];
  assert.equal(findBranch(list, 'S82').code, 's82');
  assert.equal(findBranch(list, 'סניף תל אביב – יד אליהו').code, 's79');
  assert.equal(findBranch(list, 'בן צבי').code, 's82');
  assert.equal(findBranch(list, 'תל אביב – נחלת יצחק'), null);

  const stores = { availableStores: [{ store_code: 's72', store_name: 'אור יהודה המפעל גדול פיק אפ' }, { store_code: 's79', store_name: 'תל אביב יד אליהו פיק אפ' }] };
  const fetchFn = gqlStub({ availableStores: stores });
  const address = { city: 'תל אביב', street: 'x', house: '1' };
  const d = await yochananof.resolveDelivery(address, null, { fetchFn, env: { PROVIDER_YOCHANANOF_BRANCH: 'אור יהודה' } });
  assert.deepEqual([d.branchId, d.branchName, d.note], ['s72', 'אור יהודה המפעל גדול', '']);
  const noAddress = await yochananof.resolveDelivery(null, null, { fetchFn, env: { PROVIDER_YOCHANANOF_BRANCH: 's72' } });
  assert.deepEqual([noAddress.branchId, noAddress.note], ['s72', '']);
  const missing = await yochananof.resolveDelivery(address, null, { fetchFn, env: { PROVIDER_YOCHANANOF_BRANCH: 'נחלת יצחק' } });
  assert.equal(missing.branchId, 's79');
  assert.match(missing.note, /"נחלת יצחק" אינו נקודת איסוף.*יד אליהו/);
});

test('yochananof: a guest cart is created, filled, given the pick-up method and read back; unknown skus become gaps', async () => {
  const guest = await yochananof.login({ user: '', pass: '', phone: '' }, { branchId: 's79', branchName: 'תל אביב' });
  assert.deepEqual([guest.guest, guest.branchId, guest.note], [true, 's79', GUEST_NOTE]);

  const calls = [];
  const cartState = { items: [] };
  const price = sku => (sku === '725' ? 6.9 : 9);
  const cartOut = () => ({
    id: 'CART123', total_quantity: cartState.items.length, minimum_order_amount: 250, pickup_price: 15, pickup_price_free_threshold: 999,
    shipping_addresses: cartState.shipping ? [{ selected_shipping_method: { carrier_code: 'instore', method_code: 'pickup', amount: { value: 15 } } }] : [],
    prices: { subtotal_including_tax: { value: 21.45 }, grand_total: { value: cartState.shipping ? 36.45 : 21.45 }, discounts: null },
    items: cartState.items,
  });
  const fetchFn = gqlStub({
    createEmptyCart: { createEmptyCart: 'CART123' },
    addProductsToCart: v => {
      cartState.items = v.items.filter(i => i.sku !== 'nope').map(i => ({ uid: 'u' + i.sku, quantity: i.quantity, product: { sku: i.sku, name: 'מוצר ' + i.sku, by_kilo: i.sku === '725' ? 1 : 0, stock_status: 'IN_STOCK' }, prices: { price: { value: price(i.sku) }, row_total: { value: Math.round(price(i.sku) * i.quantity * 100) / 100 } } }));
      return { addProductsToCart: { cart: { id: 'CART123' }, user_errors: [{ code: 'PRODUCT_NOT_FOUND', message: 'Could not find a product with SKU "nope"' }] } };
    },
    setShippingMethodsOnCart: () => { cartState.shipping = true; return { setShippingMethodsOnCart: { cart: { id: 'CART123' } } }; },
    'cart(cart_id': () => ({ cart: cartOut() }),
  }, calls);
  const cart = await yochananof.setCart(guest, [
    { productId: '7290019790303', name: 'חלב', qty: 2, soldBy: 'unit', meta: {} },
    { productId: '725', name: 'עגבניה', qty: 0.5, soldBy: 'weight', meta: {} },
    { productId: 'nope', name: 'אין', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  assert.ok(calls.every(c => c.store === 's79'), 'one store header for the whole run');
  assert.deepEqual(calls[1].variables, { cartId: 'CART123', items: [{ sku: '7290019790303', quantity: 2 }, { sku: '725', quantity: 0.5 }, { sku: 'nope', quantity: 1 }] });
  assert.ok(calls.some(c => c.query.includes('setShippingMethodsOnCart')));
  assert.deepEqual([cart.cartId, cart.subtotal, cart.deliveryFee, cart.total, cart.minOrder, cart.raw.guest], ['CART123', 21.45, 15, 36.45, 250, true]);
  assert.deepEqual(cart.lines.map(l => [l.productId, l.qty, l.unitPrice, l.lineTotal, l.inStock]), [['7290019790303', 2, 9, 18, true], ['725', 0.5, 6.9, 3.45, true], ['nope', 1, null, null, false]]);
  assert.equal(cart.lines[2].note, 'המוצר לא נמצא');
});

test('yochananof: an account signs in (password or SMS code), empties its own cart and fills it', async () => {
  const authError = { errors: [{ message: 'פרטי התחברות שגויים או שחשבונך מבוטל זמנית. נסה שוב ', extensions: { category: 'graphql-authentication' } }], data: { generateCustomerToken: null } };
  const bad = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(authError) });
  await assert.rejects(yochananof.login({ user: 'me@x.il', pass: 'wrong', phone: '' }, { branchId: 's79' }, { fetchFn: bad }), /נדחתה/);

  const calls = [];
  const oldItems = [{ uid: 'OLD1', quantity: 1, product: { sku: 'old', name: 'ישן', stock_status: 'IN_STOCK' }, prices: { price: { value: 1 }, row_total: { value: 1 } } }];
  let removed = false, added = [];
  const answers = {
    'generateCustomerToken(email': { generateCustomerToken: { token: 'JWT-1' } },
    sendLoginOtpV2: { sendLoginOtpV2: { success: true, error: null, nextSendAllowedAt: null } },
    generateCustomerTokenOtp: v => ({ generateCustomerTokenOtp: { success: v.c === '111222', error: v.c === '111222' ? null : 'קוד שגוי', isTooManyAttempts: false, result: v.c === '111222' ? { token: 'JWT-OTP' } : null } }),
    'customer {': { customer: { email: 'me@x.il' } },
    customerCart: () => ({ customerCart: {
      id: 'CUST-CART', total_quantity: 1, minimum_order_amount: 250, pickup_price: 15, pickup_price_free_threshold: 999,
      shipping_addresses: [{ selected_shipping_method: { carrier_code: 'instore', method_code: 'pickup', amount: { value: 15 } } }],
      prices: { subtotal_including_tax: { value: 18 }, grand_total: { value: 33 }, discounts: [{ label: 'מבצע', amount: { value: 2 } }] },
      items: removed ? added : oldItems,
    } }),
    removeItemFromCart: () => { removed = true; return { removeItemFromCart: { cart: { id: 'CUST-CART' } } }; },
    addProductsToCart: v => { added = v.items.map(i => ({ uid: 'n' + i.sku, quantity: i.quantity, product: { sku: i.sku, name: 'מוצר', stock_status: 'IN_STOCK' }, prices: { price: { value: 9 }, row_total: { value: 18 } } })); return { addProductsToCart: { cart: { id: 'CUST-CART' }, user_errors: [] } }; },
    setShippingMethodsOnCart: { setShippingMethodsOnCart: { cart: { id: 'CUST-CART' } } },
  };
  const fetchFn = gqlStub(answers, calls);
  const s = await yochananof.login({ user: 'me@x.il', pass: 'right', phone: '' }, { branchId: 's79', branchName: 'תל אביב' }, { fetchFn });
  assert.deepEqual([s.guest, s.token, s.userId, s.branchId], [false, 'JWT-1', 'me@x.il', 's79']);
  assert.equal(calls[0].store, undefined, 'the login mutation carries no store header');
  assert.deepEqual(calls[0].variables, { email: 'me@x.il', password: 'right' });

  const cart = await yochananof.setCart(s, [{ productId: '7290019790303', name: 'חלב', qty: 2, soldBy: 'unit', meta: {} }], { fetchFn });
  const mine = calls.slice(2);
  assert.deepEqual(mine.map(c => c.query.trim().slice(0, 30).replace(/\s+/g, ' ')),
    ['{ customerCart { id total_quan', 'mutation ($id: String!, $uid: ', 'mutation ($cartId: String!, $i', 'mutation ($id: String!) { setS', '{ customerCart { id total_quan']);
  assert.deepEqual(mine[1].variables, { id: 'CUST-CART', uid: 'OLD1' });
  assert.deepEqual(mine[2].variables, { cartId: 'CUST-CART', items: [{ sku: '7290019790303', quantity: 2 }] });
  assert.deepEqual([cart.cartId, cart.subtotal, cart.deliveryFee, cart.discount, cart.total, cart.raw.guest], ['CUST-CART', 18, 15, 2, 33, false]);
  assert.deepEqual(cart.lines.map(l => [l.productId, l.qty, l.lineTotal]), [['7290019790303', 2, 18]]);

  // Phone + relay instead of a password.
  const waited = [];
  const otp = { configured: true, wait: async since => { waited.push(since); return '111222'; } };
  const byPhone = await yochananof.login({ user: '', pass: '', phone: '0501234567' }, { branchId: 's79' }, { fetchFn, otp });
  assert.deepEqual([byPhone.guest, byPhone.token], [false, 'JWT-OTP']);
  const sent = calls.find(c => c.query.includes('sendLoginOtpV2'));
  assert.deepEqual(sent.variables, { m: '0501234567' });
  assert.equal(waited.length, 1);
  await assert.rejects(yochananof.login({ user: '', pass: '', phone: '0501234567' }, { branchId: 's79' }, { fetchFn, otp: { configured: true, wait: async () => '000000' } }), e => e.code === 'needs_2fa' && /קוד שגוי/.test(e.message));
  await assert.rejects(yochananof.login({ user: '', pass: '', phone: '0501234567' }, { branchId: 's79' }, { fetchFn }), e => e.code === 'needs_2fa', 'no relay');
});
