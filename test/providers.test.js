import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PROVIDERS, providerById, isEnabled, enabledProviders, runnerFor, credsFor, validateProvider, providerSummary, modeFor } from '../lib/providers/index.js';
import tivtaam, { mapProduct as mapTivtaam, mapLine, GUEST_NOTE } from '../lib/providers/tivtaam.js';
import ramilevy, { mapProduct as mapRamilevy } from '../lib/providers/ramilevy.js';
import { jsonFetch, money } from '../lib/providers/http.js';

const fixture = async name => JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
// A fetch stub that answers by URL substring and records what was asked.
const stub = (routes, calls = []) => async (url, init) => {
  const u = String(url);
  calls.push({ url: u, init });
  const hit = routes.find(([k]) => u.includes(k));
  if (!hit) return { ok: false, status: 404, text: async () => 'no route for ' + u };
  const body = typeof hit[1] === 'function' ? hit[1](u, init) : hit[1];
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};

test('registry: ids, enablement from env, runner placement', () => {
  assert.deepEqual(Object.keys(PROVIDERS).sort(), ['hazihinam', 'keshetteamim', 'osherad', 'ramilevy', 'shufersal', 'tivtaam', 'yochananof']);
  assert.equal(providerById('nope'), null);
  const env = { PROVIDER_TIVTAAM_USER: 'u', PROVIDER_TIVTAAM_PASS: 'p', PROVIDER_RAMILEVY_USER: 'x' };
  assert.equal(isEnabled(tivtaam, env), true);
  assert.equal(modeFor(tivtaam, env), 'account');
  assert.equal(modeFor(ramilevy, env), 'guest', 'an account needs both user and pass; without, guest');
  assert.deepEqual(enabledProviders(env).map(p => p.id), ['tivtaam', 'ramilevy', 'shufersal', 'yochananof', 'hazihinam', 'keshetteamim', 'osherad']);
  assert.deepEqual(credsFor(tivtaam, env), { user: 'u', pass: 'p' });
  assert.equal(runnerFor(tivtaam, env), 'vercel');
  assert.equal(runnerFor(tivtaam, { ...env, PROVIDER_TIVTAAM_RUNNER: 'External' }), 'external');
  assert.deepEqual(providerSummary(env).find(p => p.id === 'tivtaam'), { id: 'tivtaam', name: 'טיב טעם', site: 'https://www.tivtaam.co.il', enabled: true, mode: 'account', runner: 'vercel' });
  // Without credentials Tiv Taam still prices the list as a guest; Rami Levy can't.
  assert.deepEqual(providerSummary({}).map(p => [p.id, p.mode, p.enabled]), [['tivtaam', 'guest', true], ['ramilevy', 'guest', true], ['shufersal', 'guest', true], ['yochananof', 'guest', true], ['hazihinam', 'guest', true], ['keshetteamim', 'guest', true], ['osherad', 'guest', true]]);
  assert.equal(modeFor(tivtaam, { PROVIDER_TIVTAAM_GUEST: '0' }), 'off');
  assert.throws(() => validateProvider({ id: 'x', name: 'X', site: 's' }), /cartUrl must be a function/);
  assert.throws(() => validateProvider({ ...tivtaam, id: 'Bad-Id' }), /lowercase/);
});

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

test('ramilevy: catalog maps the real response; an account needs 2FA; a guest is priced from the catalog', async () => {
  const milk = await fixture('ramilevy/catalog-milk.json');
  const calls = [];
  const fetchFn = stub([['/api/catalog', milk]], calls);
  const out = await ramilevy.search('חלב', { limit: 2, fetchFn });
  assert.deepEqual(JSON.parse(calls[0].init.body), { q: 'חלב', store: '331', aggs: 1 });
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].productId, out[0].name, out[0].price, out[0].inStock, out[0].soldBy, out[0].meta.department], ['419939', 'חלב טרי 3% 1 ליטר רמי לוי', 7.1, true, 'unit', 'חלב ביצים וסלטים']);
  assert.equal(mapRamilevy({ id: 1, name: 'x', price: { price: 2 }, available_in: [5] }, 331).inStock, false);
  assert.equal(mapRamilevy({ id: 1, name: 'עגבניות', unit: 'ק"ג', price: { price: 6 } }, 331).soldBy, 'weight');
  assert.equal(mapRamilevy({ id: 1, name: 'מלפפון', prop: { by_kilo: 1 }, price: { price: 6 } }, 331).soldBy, 'weight');
  await assert.rejects(ramilevy.login({ user: 'a', pass: 'b' }), e => e.code === 'needs_2fa');

  const guest = await ramilevy.login({ user: '', pass: '' }, { branchId: '999', branchName: 'סניף בדיקה' });
  assert.deepEqual([guest.guest, guest.branchId, guest.branchName], [true, '999', 'סניף בדיקה']);
  const cart = await ramilevy.setCart(guest, [
    { productId: '419939', name: 'חלב טרי 3% 1 ליטר רמי לוי', qty: 2, soldBy: 'unit', meta: { barcode: 7290001794852 } },
    { productId: '999', name: 'לא קיים', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  assert.deepEqual(JSON.parse(calls.at(-2).init.body), { q: '7290001794852', store: '999', aggs: 1 }, 'a pinned barcode is looked up exactly');
  assert.deepEqual([cart.cartId, cart.subtotal, cart.deliveryFee, cart.raw.catalogOnly], [null, 0, null, true]);
  assert.deepEqual([cart.lines[0].lineTotal, cart.lines[0].inStock], [14.2, false], 'store 999 is not in that product\'s available_in, so it does not count');
  assert.deepEqual([cart.lines[1].inStock, cart.lines[1].note], [false, 'לא נמצא בקטלוג']);
});

test('ramilevy: resolveDelivery picks a delivering store in the address city from the public store list', async () => {
  const list = { stores: { data: [
    { name: 'אומן', city: 'ירושלים', internet_store_id: 82, delivery: 0 },
    { name: 'רמת החייל', city: 'תל אביב - יפו', internet_store_id: 412, delivery: 1 },
    { name: 'אסתר המלכה', city: 'תל אביב - יפו', internet_store_id: 1197, delivery: 0 },
  ] } };
  const fetchFn = stub([['/api/stores', list]]);
  const d = await ramilevy.resolveDelivery({ city: 'תל אביב', street: 'דיזנגוף', house: '50' }, null, { fetchFn });
  assert.deepEqual([d.branchId, d.branchName, d.note], ['412', 'רמת החייל', '']);
  const none = await ramilevy.resolveDelivery({ city: 'אילת', street: 'x', house: '1' }, null, { fetchFn });
  assert.equal(none.branchId, '331');
  assert.match(none.note, /לא נמצא סניף/);
});

test('jsonFetch: JSON-encodes object params, times out, and reports HTTP errors without the request body', async () => {
  const calls = [];
  const fetchFn = stub([['ok', { fine: 1 }]], calls);
  const r = await jsonFetch('https://x.test/ok', { query: { a: { b: 1 }, c: 'd', e: null }, fetchFn });
  assert.deepEqual(r, { fine: 1 });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('a'), '{"b":1}');
  assert.equal(u.searchParams.get('c'), 'd');
  assert.equal(u.searchParams.has('e'), false);
  assert.equal(calls[0].init.headers['user-agent'].includes('Mozilla'), true);

  const slow = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => { const e = new Error('x'); e.name = 'AbortError'; rej(e); }));
  await assert.rejects(jsonFetch('https://x.test/slow', { fetchFn: slow, timeoutMs: 5 }), /timed out/);

  const bad = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  await assert.rejects(jsonFetch('https://x.test/p', { method: 'POST', body: { password: 'hunter2' }, fetchFn: bad }),
    e => e.status === 500 && /HTTP 500/.test(e.message) && !/hunter2/.test(e.message));
  assert.equal(money('12.5'), 12.5);
  assert.equal(money(undefined), null);
  assert.equal(money(null), null, 'a missing price is not zero');
  assert.equal(money(0), 0);

  // A 3xx that carries JSON is a success (SelfPoint's area lookup answers 303).
  const r303 = await jsonFetch('https://x.test/a', { fetchFn: async () => ({ ok: false, status: 303, text: async () => '{"id":1}' }) });
  assert.deepEqual(r303, { id: 1 });
  const arr = [];
  await jsonFetch('https://x.test/ok', { query: { t: [1, 5] }, fetchFn: stub([['ok', {}]], arr) });
  assert.deepEqual(new URL(arr[0].url).searchParams.getAll('t'), ['1', '5']);
});
