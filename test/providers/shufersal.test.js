import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import shufersal, { mapProduct, parseCartFragment, GUEST_NOTE } from '../../lib/providers/shufersal.js';

const fixture = async name => JSON.parse(await readFile(new URL(`../fixtures/shufersal/${name}`, import.meta.url), 'utf8'));
const html = async name => readFile(new URL(`../fixtures/shufersal/${name}`, import.meta.url), 'utf8');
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

test('shufersal: the cart fragment is read from the real markup (recorded 2026-09-26)', async () => {
  const full = parseCartFragment(await html('cart-load.html'));
  assert.deepEqual([...full.entries].map(([k, v]) => [k, v.name, v.qty, v.lineTotal, v.entryNumber, v.byWeight]),
    [['P_42411', 'חלב 3% בבקבוק', 2, 14.7, 0, false], ['P_22', 'עגבניה', 0.5, 4.45, 1, true]]);
  assert.deepEqual([full.totalItems, full.total, full.linesTotal, full.error], [2, 54.05, 18.15, '']);
  const failed = parseCartFragment(await html('cart-add-failed.html'));
  assert.deepEqual([failed.entries.size, failed.totalItems, failed.error], [0, 0, 'הוספת הפריט נכשלה']);
});

// The storefront: a login page with a CSRF meta and cookies, a login POST that
// redirects, my-account that is 200 only when signed in, and cart calls that
// answer the cart fragment.
function storefront({ password = 'right' } = {}, calls = []) {
  const loaded = html('cart-load.html'), failed = html('cart-add-failed.html');
  let signedIn = false;
  const page = tok => `<html><head><meta name="_csrf" content="${tok}" /></head><body><form id="loginForm"></form></body></html>`;
  const resp = (status, text, { cookies = [], location = '' } = {}) => ({
    ok: status < 400, status, text: async () => text,
    headers: { getSetCookie: () => cookies, get: h => (h === 'location' ? location : null) },
  });
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, init });
    const cookie = init.headers?.cookie || '';
    if (u.pathname.endsWith('/login')) return resp(200, page('TOK1'), { cookies: ['JSESSIONID=S1; Path=/online', 'XSRF-TOKEN=TOK1; Path=/online'] });
    if (u.pathname.endsWith('/j_spring_security_check')) {
      const form = new URLSearchParams(init.body);
      if (form.get('CSRFToken') !== 'TOK1' || !cookie.includes('JSESSIONID=S1')) return resp(405, 'Method Not Allowed');
      if (form.get('j_password') !== password) return resp(302, '', { location: 'https://www.shufersal.co.il/online/he/login/?error=true' });
      signedIn = true;
      return resp(302, '', { location: 'https://www.shufersal.co.il/online/he/', cookies: ['JSESSIONID=S2; Path=/online', 'XSRF-TOKEN=TOK2; Path=/online'] });
    }
    if (u.pathname.endsWith('/my-account')) return signedIn && cookie.includes('JSESSIONID=S2') ? resp(200, page('TOK2')) : resp(302, '', { location: 'https://www.shufersal.co.il/online/he/login' });
    const tok = signedIn ? 'TOK2' : 'TOK1';
    if (u.pathname.endsWith('/cart/remove')) return new URLSearchParams(init.body).get('CSRFToken') === tok ? resp(200, await failed) : resp(405, 'Method Not Allowed');
    if (u.pathname.endsWith('/cart/add')) {
      if (init.headers.CSRFToken !== tok) return resp(405, 'Method Not Allowed');
      const body = JSON.parse(init.body);
      return resp(200, body.productCode === 'P_nope' ? await failed : await loaded);
    }
    if (u.pathname.endsWith('/cart/load')) return resp(200, await loaded);
    return resp(404, 'no route ' + u.pathname);
  };
  return fetchFn;
}

test('shufersal: a guest session builds and prices an anonymous cart through the storefront', async () => {
  const calls = [];
  const fetchFn = storefront({}, calls);
  const guest = await shufersal.login({ user: '', pass: '' }, await shufersal.resolveDelivery({ city: 'x' }), { fetchFn });
  assert.deepEqual([guest.guest, guest.branchName, guest.note, guest.csrf, guest.cookies.JSESSIONID], [true, 'שופרסל אונליין', GUEST_NOTE, 'TOK1', 'S1']);

  const cart = await shufersal.setCart(guest, [
    { productId: 'P_42411', name: 'חלב 3% בבקבוק', qty: 2, soldBy: 'unit', meta: { sku: '42411' } },
    { productId: 'P_22', name: 'עגבניה', qty: 0.5, soldBy: 'weight', meta: {} },
    { productId: 'P_nope', name: 'אין', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  const paths = calls.map(c => c.path);
  assert.deepEqual(paths.filter(p => p.includes('/cart/')), ['/online/he/cart/remove', '/online/he/cart/add', '/online/he/cart/add', '/online/he/cart/add', '/online/he/cart/load']);
  const adds = calls.filter(c => c.path.endsWith('/cart/add')).map(c => JSON.parse(c.init.body));
  assert.deepEqual(adds.map(a => [a.productCode, a.sellingMethod, a.qty]), [['P_42411', 'BY_UNIT', 2], ['P_22', 'BY_WEIGHT', 0.5], ['P_nope', 'BY_UNIT', 1]]);
  assert.ok(calls.filter(c => c.path.includes('/cart/')).every(c => c.init.headers.cookie.includes('JSESSIONID=S1')), 'the session cookies travel with every cart call');
  assert.deepEqual([cart.subtotal, cart.deliveryFee, cart.total, cart.raw.guest, cart.raw.totalItems], [18.15, 35.9, 54.05, true, 2]);
  assert.deepEqual(cart.lines.map(l => [l.productId, l.name, l.qty, l.unitPrice, l.lineTotal, l.inStock]),
    [['P_42411', 'חלב 3% בבקבוק', 2, 7.35, 14.7, true], ['P_22', 'עגבניה', 0.5, 8.9, 4.45, true], ['P_nope', 'אין', 1, null, null, false]]);
  assert.equal(cart.lines[2].note, 'הוספת הפריט נכשלה');
  assert.match(cart.note, /דמי המשלוח חושבו/);
});

test('shufersal: an account signs in with the CSRF token, proves it on my-account, and keeps the new session', async () => {
  const calls = [];
  const fetchFn = storefront({ password: 'right' }, calls);
  await assert.rejects(shufersal.login({ user: 'me@x.il', pass: 'wrong' }, null, { fetchFn }), /נדחתה/);

  const s = await shufersal.login({ user: 'me@x.il', pass: 'right' }, { branchId: 'online', branchName: 'שופרסל אונליין' }, { fetchFn });
  assert.deepEqual([s.guest, s.token, s.cookies.JSESSIONID, s.csrf, s.note], [false, 'cookie', 'S2', 'TOK2', '']);
  const login = calls.filter(c => c.path.endsWith('/j_spring_security_check')).at(-1);
  const form = new URLSearchParams(login.init.body);
  assert.deepEqual([form.get('j_username'), form.get('j_password'), form.get('remember-me'), form.get('CSRFToken')], ['me@x.il', 'right', 'True', 'TOK1']);
  assert.equal(login.init.redirect, 'manual');

  const before = calls.length;
  const cart = await shufersal.setCart(s, [{ productId: 'P_42411', name: 'חלב', qty: 2, soldBy: 'unit', meta: {} }], { fetchFn });
  const mine = calls.slice(before).filter(c => c.path.includes('/cart/'));
  assert.ok(mine.length >= 2 && mine.every(c => c.init.headers.cookie.includes('JSESSIONID=S2')), 'the account session is what the cart calls use');
  assert.equal(mine.find(c => c.path.endsWith('/cart/add')).init.headers.CSRFToken, 'TOK2');
  assert.equal(cart.raw.guest, false);
  assert.equal(cart.lines[0].lineTotal, 14.7);
});
