import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import tivtaam, { mapProduct as mapTivtaam, mapLine, GUEST_NOTE } from '../../lib/providers/tivtaam.js';
import { stub } from '../helpers/stub.js';
const fixture = async name => JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

test('tivtaam: search maps the real response shape, filters by stock, and asks for in-stock only', async () => {
  const milk = await fixture('tivtaam/search-milk.json');
  const calls = [];
  const fetchFn = stub([['/branches/937/products', milk]], calls);
  const out = await tivtaam.search('חלב', { limit: 4, delivery: { branchId: '937' }, fetchFn });
  assert.equal(calls.length, 1);
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('query'), 'חלב');
  assert.equal(u.searchParams.get('size'), '4');
  assert.deepEqual(JSON.parse(u.searchParams.get('filters')), { must: { term: { 'branch.isActive': true, 'branch.isVisible': true } } });
  assert.equal(out.length, milk.products.length);
  const first = out[0];
  assert.equal(first.productId, '19256077');
  assert.equal(first.name, 'חלב מועשר 3% 1 ליטר רמת הגולן');
  assert.equal(first.price, 11.2);
  assert.equal(first.inStock, false, 'that branch has it inactive/invisible');
  assert.equal(first.soldBy, 'unit');
});

test('tivtaam: weighable products carry the site average unit weight', async () => {
  const tom = await fixture('tivtaam/search-tomatoes.json');
  const p = mapTivtaam(tom.products[0], 937);
  assert.deepEqual([p.name, p.price, p.inStock, p.soldBy, p.weightStepKg, p.meta.unitWeightKg], ['עגבניות', 8.9, true, 'weight', 0.1, 0.15]);
  const cherry = mapTivtaam(tom.products[2], 937);
  assert.equal(cherry.soldBy, 'unit');
});

test('tivtaam: login sends username/password and keeps the token; a rejection is a clear error', async () => {
  const calls = [];
  const fetchFn = stub([['/sessions', { token: 'tok-123', userId: 42 }], ['/branches', { branches: [{ id: 937, name: 'אשדוד' }] }]], calls);
  const s = await tivtaam.login({ user: 'me@x.il', pass: 'secret' }, { branchId: '937', areaId: null }, { fetchFn });
  assert.deepEqual([s.token, s.userId, s.branchId], ['tok-123', 42, '937']);
  const sent = JSON.parse(calls[0].init.body);
  assert.deepEqual(sent, { username: 'me@x.il', password: 'secret', recaptchaHash: '' });

  const bad = async () => ({ ok: false, status: 401, text: async () => '{"error":"bad"}' });
  await assert.rejects(tivtaam.login({ user: 'a', pass: 'b' }, { branchId: '1' }, { fetchFn: bad }), /נדחתה/);
});

test('tivtaam: without credentials login yields a guest session that carries the delivery facts', async () => {
  const s = await tivtaam.login({ user: '', pass: '' }, { branchId: '3463', branchName: 'ראשון לציון', areaId: 9906, deliveryFee: 29.9, minOrder: null, deliveryProductId: 1966627 });
  assert.deepEqual([s.guest, s.token, s.userId, s.branchId, s.deliveryFee, s.deliveryProductId, s.note], [true, null, null, '3463', 29.9, 1966627, GUEST_NOTE]);
});

// The cart shape below is the real one (curl, 2026-09-26): POST answers
// {cart:{…}}, PATCH answers the cart itself; weighable quantities are kg.
const siteLine = (id, quantity, unitPrice, weighable = false) => ({
  retailerProductId: id, quantity, soldBy: null, type: 1, isCase: false, isProductOutOfStock: false,
  text: 'מוצר ' + id, unitPrice, totalPrice: unitPrice == null ? null : Math.round(unitPrice * quantity * 100) / 100,
  product: { id, isWeighable: weighable, weight: weighable ? 0.15 : null, branch: { regularPrice: unitPrice, isOutOfStock: false } },
});

test('tivtaam: a guest setCart POSTs a new cart with kg quantities and reads prices off the answer', async () => {
  const calls = [];
  const fetchFn = stub([['/branches/3463/carts', (u, init) => {
    const lines = JSON.parse(init.body).lines;
    return { cart: { id: 86848561, totalPrice: 18.26, deliveryCostWithoutTax: 0,
      lines: lines.map(l => siteLine(l.retailerProductId, l.quantity, l.retailerProductId === 1985513 ? 8.9 : l.retailerProductId === 404 ? null : 7.35, l.retailerProductId === 1985513)) } };
  }]], calls);
  const session = { guest: true, token: null, branchId: '3463', deliveryFee: 29.9, minOrder: null, deliveryProductId: 1966627 };
  const out = await tivtaam.setCart(session, [
    { productId: '5566311', qty: 2, soldBy: 'unit', meta: {} },
    { productId: '1985513', qty: 0.4, soldBy: 'weight', meta: { unitWeightKg: 0.15 } },
    { productId: '404', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  assert.equal(calls.length, 1, 'no GET for a guest');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, undefined);
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.lines.map(l => [l.retailerProductId, l.quantity, l.soldBy, l.type]), [[5566311, 2, null, 1], [1985513, 0.4, null, 1], [404, 1, null, 1]]);
  assert.deepEqual([body.deliveryProduct_Id, body.deliveryType], [1966627, 1]);
  assert.equal(out.cartId, '86848561');
  assert.deepEqual([out.subtotal, out.deliveryFee, out.minOrder, out.raw.guest], [18.26, 29.9, null, true]);
  const tom = out.lines.find(l => l.productId === '1985513');
  assert.deepEqual([tom.qty, tom.unitPrice, tom.lineTotal, tom.soldBy, tom.inStock], [0.4, 8.9, 3.56, 'weight', true]);
  const gone = out.lines.find(l => l.productId === '404');
  assert.deepEqual([gone.inStock, gone.unitPrice, gone.note], [false, null, 'לא נמכר בסניף שמשרת את הכתובת']);
});

test('tivtaam: with an account setCart reads the open cart and zeroes the lines it does not want', async () => {
  let cart = { id: 555, lines: [siteLine(1, 2, 10), siteLine(9, 1, 3)] };
  const calls = [];
  const fetchFn = stub([
    ['/carts/555', (u, init) => { const lines = JSON.parse(init.body).lines; cart = { id: 555, totalPrice: 30, lines: lines.map(l => siteLine(l.retailerProductId, l.quantity, 10)) }; return cart; }],
    ['/carts', () => cart],
  ], calls);
  const out = await tivtaam.setCart({ token: 't', userId: 42, branchId: '937', cartId: null }, [{ productId: '1', qty: 3, soldBy: 'unit', meta: {} }], { fetchFn });
  assert.deepEqual(calls.map(c => c.init.method || 'GET'), ['GET', 'PATCH']);
  assert.equal(calls[1].init.headers.authorization, 'Bearer t');
  assert.deepEqual(JSON.parse(calls[1].init.body).lines.map(l => [l.retailerProductId, l.quantity]), [[1, 3], [9, 0]]);
  assert.equal(out.cartId, '555');
  assert.deepEqual(out.lines.map(l => [l.productId, l.qty]), [['1', 3]], 'zeroed lines are not reported');
  assert.equal(out.subtotal, 30);
});

test('tivtaam: resolveDelivery finds the branch serving the address (303 + JSON), or falls back with a note', async () => {
  const area = { id: 9906, name: 'דרום ת"א', branchId: 3463, branchName: 'ראשון לציון - אוטומטי', deliveryAreaPrice: 29.9, deliveryMinimumCost: null, deliveryProductId: 1966627, isBranchOnline: true };
  const calls = [];
  const routes = [
    ['/branches', { branches: [{ id: 937, name: 'אשדוד' }, { id: 3463, name: 'ראשון לציון - אוטומטי' }] }],
    ['/addresses/cities', { cities: [{ id: 1212, name: 'תל אביב - יפו' }] }],
    ['/addresses/streets', { streets: [{ id: 5, name: 'דיזנגוף' }] }],
  ];
  const ok = stub([['/areas', area], ...routes], calls);
  const fetchFn = async (url, init) => { const r = await ok(url, init); return String(url).includes('/areas') ? { ...r, ok: false, status: 303 } : r; };
  const d = await tivtaam.resolveDelivery({ city: 'תל אביב', street: 'דיזנגוף', house: '50' }, null, { fetchFn });
  assert.deepEqual(d, { branchId: '3463', branchName: 'ראשון לציון - אוטומטי', areaId: 9906, areaName: 'דרום ת"א', deliveryFee: 29.9, minOrder: null, deliveryProductId: 1966627, note: '' });
  const u = new URL(calls.find(c => c.url.includes('/areas')).url);
  assert.deepEqual(u.searchParams.getAll('deliveryTypeId'), ['1', '5']);
  assert.deepEqual(JSON.parse(u.searchParams.get('address')), { city: 'תל אביב - יפו', cityId: 1212, street: 'דיזנגוף', streetId: 5, houseNumber: '50' });

  const noArea = stub([['/areas', { errors: [{ msg: 'Invalid value' }] }], ...routes]);
  const failing = async (url, init) => { const r = await noArea(url, init); return String(url).includes('/areas') ? { ...r, ok: false, status: 400 } : r; };
  const f = await tivtaam.resolveDelivery({ city: 'תל אביב', street: 'הרצל', house: '12' }, null, { fetchFn: failing });
  assert.equal(f.branchId, '937');
  assert.match(f.note, /HTTP 400/);
  const none = await tivtaam.resolveDelivery(null, null, { fetchFn: ok });
  assert.match(none.note, /לא הוגדרה/);
});

test('tivtaam: mapLine reads the site line shape', () => {
  const l = mapLine({ retailerProductId: 1985513, quantity: 0.4, unitPrice: 8.9, totalPrice: 3.56, text: 'עגבניות ', isProductOutOfStock: false, product: { isWeighable: true, weight: 0.15, branch: {} } });
  assert.deepEqual(l, { productId: '1985513', name: 'עגבניות', qty: 0.4, unitPrice: 8.9, lineTotal: 3.56, inStock: true, soldBy: 'weight', note: '' });
});
