import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PROVIDERS, providerById, isEnabled, enabledProviders, runnerFor, credsFor, validateProvider, providerSummary } from '../lib/providers/index.js';
import tivtaam, { mapProduct as mapTivtaam } from '../lib/providers/tivtaam.js';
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
  assert.deepEqual(Object.keys(PROVIDERS).sort(), ['ramilevy', 'tivtaam']);
  assert.equal(providerById('nope'), null);
  const env = { PROVIDER_TIVTAAM_USER: 'u', PROVIDER_TIVTAAM_PASS: 'p', PROVIDER_RAMILEVY_USER: 'x' };
  assert.equal(isEnabled(tivtaam, env), true);
  assert.equal(isEnabled(ramilevy, env), false, 'needs both user and pass');
  assert.deepEqual(enabledProviders(env).map(p => p.id), ['tivtaam']);
  assert.deepEqual(credsFor(tivtaam, env), { user: 'u', pass: 'p' });
  assert.equal(runnerFor(tivtaam, env), 'vercel');
  assert.equal(runnerFor(tivtaam, { ...env, PROVIDER_TIVTAAM_RUNNER: 'External' }), 'external');
  assert.deepEqual(providerSummary(env).find(p => p.id === 'tivtaam'), { id: 'tivtaam', name: 'טיב טעם', site: 'https://www.tivtaam.co.il', enabled: true, runner: 'vercel' });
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
  await assert.rejects(tivtaam.login({ user: '', pass: '' }, null), /PROVIDER_TIVTAAM_USER/);
});

test('tivtaam: setCart replaces the open cart (zeroing lines we do not want) and converts kg to units', async () => {
  const product = (id, price, weight) => ({ id, names: { 1: { short: 'p' + id } }, branch: { regularPrice: price, isOutOfStock: false }, isWeighable: Boolean(weight), weight });
  let cart = { id: 555, lines: [{ retailerProductId: 1, quantity: 2, type: 1, product: product(1, 10) }, { retailerProductId: 9, quantity: 1, type: 1, product: product(9, 3) }] };
  const calls = [];
  const fetchFn = stub([
    ['/carts/555', (u, init) => {
      const lines = JSON.parse(init.body).lines;
      cart = { id: 555, lines: lines.filter(l => l.quantity > 0).map(l => ({ retailerProductId: l.retailerProductId, quantity: l.quantity, type: 1, product: product(l.retailerProductId, l.retailerProductId === 7 ? 8.9 : 10, l.retailerProductId === 7 ? 0.15 : null) })) };
      return cart;
    }],
    ['/carts', () => cart],
  ], calls);
  const session = { token: 't', userId: 42, branchId: '937' };
  const out = await tivtaam.setCart(session, [
    { productId: '1', qty: 3, soldBy: 'unit', meta: {} },
    { productId: '7', qty: 0.4, soldBy: 'weight', meta: { unitWeightKg: 0.15 } },
  ], { fetchFn });
  const save = calls.find(c => c.init?.method === 'PATCH');
  assert.ok(save, 'PATCHes the existing cart');
  assert.equal(save.init.headers.authorization, 'Bearer t');
  const sent = JSON.parse(save.init.body).lines;
  assert.deepEqual(sent.map(l => [l.retailerProductId, l.quantity]), [[1, 3], [7, 3], [9, 0]], '0.4 kg of 0.15 kg tomatoes = 3 units; the old line 9 is zeroed');
  assert.equal(out.cartId, '555');
  const tomato = out.lines.find(l => l.productId === '7');
  assert.deepEqual([tomato.qty, tomato.unitPrice, tomato.lineTotal], [0.45, 8.9, 4.01]);
  assert.equal(out.subtotal, 34.01);
});

test('tivtaam: resolveDelivery falls back to the first branch with a note when the area lookup fails', async () => {
  const fetchFn = stub([
    ['/branches', { branches: [{ id: 937, name: 'אשדוד' }, { id: 939, name: 'באר שבע' }] }],
    ['/addresses/cities', { cities: [{ id: 1212, name: 'תל אביב - יפו' }] }],
    ['/addresses/streets', { streets: [{ id: 5, name: 'הרצל' }] }],
  ]);
  const d = await tivtaam.resolveDelivery({ city: 'תל אביב', street: 'הרצל', house: '12' }, null, { fetchFn });
  assert.equal(d.branchId, '937');
  assert.match(d.note, /לא זוהה/);
  const none = await tivtaam.resolveDelivery(null, null, { fetchFn });
  assert.match(none.note, /לא הוגדרה/);
});

test('ramilevy: catalog maps the real response; login and cart need 2FA', async () => {
  const milk = await fixture('ramilevy/catalog-milk.json');
  const calls = [];
  const fetchFn = stub([['/api/catalog', milk]], calls);
  const out = await ramilevy.search('חלב', { limit: 2, fetchFn });
  assert.deepEqual(JSON.parse(calls[0].init.body), { q: 'חלב', store: '331', aggs: 1 });
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].productId, out[0].name, out[0].price, out[0].inStock, out[0].soldBy], ['419939', 'חלב טרי 3% 1 ליטר רמי לוי', 7.1, true, 'unit']);
  assert.equal(mapRamilevy({ id: 1, name: 'x', price: { price: 2 }, available_in: [5] }, 331).inStock, false);
  assert.equal(mapRamilevy({ id: 1, name: 'עגבניות', unit: 'ק"ג', price: { price: 6 } }, 331).soldBy, 'weight');
  await assert.rejects(ramilevy.login({ user: 'a', pass: 'b' }), e => e.code === 'needs_2fa');
  await assert.rejects(ramilevy.setCart({}, []), e => e.code === 'needs_2fa');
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
});
