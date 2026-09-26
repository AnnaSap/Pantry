import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ramilevy, { mapProduct as mapRamilevy, GUEST_NOTE as RL_GUEST, CAPTCHA_NOTE } from '../../lib/providers/ramilevy.js';
import { stub } from '../helpers/stub.js';
const fixture = async name => JSON.parse(await readFile(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'));

test('ramilevy: catalog maps the real response; guest and account carts are priced by the site, delivery line = fee', async () => {
  const milk = await fixture('ramilevy/catalog-milk.json');
  const cart = await fixture('ramilevy/cart.json');
  const calls = [];
  const fetchFn = stub([['/api/catalog', milk], ['/api/v2/cart', cart]], calls);
  const out = await ramilevy.search('חלב', { limit: 2, fetchFn });
  assert.deepEqual(JSON.parse(calls[0].init.body), { q: 'חלב', store: '331', aggs: 1 });
  assert.equal(out.length, 2);
  assert.deepEqual([out[0].productId, out[0].name, out[0].price, out[0].inStock, out[0].soldBy, out[0].meta.department], ['419939', 'חלב טרי 3% 1 ליטר רמי לוי', 7.1, true, 'unit', 'חלב ביצים וסלטים']);
  assert.equal(mapRamilevy({ id: 1, name: 'x', price: { price: 2 }, available_in: [5] }, 331).inStock, false);
  assert.equal(mapRamilevy({ id: 1, name: 'עגבניות', unit: 'ק"ג', price: { price: 6 } }, 331).soldBy, 'weight');
  assert.equal(mapRamilevy({ id: 1, name: 'מלפפון', prop: { by_kilo: 1 }, price: { price: 6 } }, 331).soldBy, 'weight');

  const guest = await ramilevy.login({ user: '', pass: '', phone: '', token: '' }, { branchId: '331', branchName: 'סניף בדיקה', supplyDate: '2026-09-28', deliveryFee: 35.9 });
  assert.deepEqual([guest.guest, guest.token, guest.branchId, guest.branchName, guest.supplyDate, guest.note], [true, null, '331', 'סניף בדיקה', '2026-09-28', RL_GUEST]);
  const priced = await ramilevy.setCart(guest, [
    { productId: '2', name: 'עגבניה', qty: 0.5, soldBy: 'weight', meta: {} },
    { productId: '419939', name: 'חלב טרי 3% 1 ליטר רמי לוי', qty: 1, soldBy: 'unit', meta: {} },
    { productId: '999', name: 'לא קיים', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  const sent = JSON.parse(calls.at(-1).init.body);
  assert.deepEqual(sent, { store: 331, isClub: 0, supplyAt: new Date('2026-09-28T09:00:00+03:00').toISOString(), items: { 2: '0.50', 419939: '1.00', 999: '1.00' }, meta: null });
  assert.equal(calls.at(-1).init.headers.ecomtoken, undefined);
  assert.deepEqual([priced.subtotal, priced.deliveryFee, priced.raw.guest, priced.raw.clubDeliveryFee], [10.55, 35.9, true, 29.9]);
  assert.deepEqual(priced.lines.map(l => [l.productId, l.qty, l.unitPrice, l.lineTotal, l.inStock]), [['2', 0.5, 6.9, 3.45, true], ['419939', 1, 7.1, 7.1, true], ['999', 1, null, null, false]]);

  // A token from the browser is the account: the same call with the EcomToken header.
  const acct = await ramilevy.login({ user: 'me@x.il', pass: '', phone: '', token: 'ECOM' }, { branchId: '331' });
  assert.deepEqual([acct.guest, acct.token], [false, 'ECOM']);
  await ramilevy.setCart(acct, [{ productId: '2', qty: 0.5, soldBy: 'weight', meta: {} }], { fetchFn });
  assert.equal(calls.at(-1).init.headers.ecomtoken, 'ECOM');
  assert.equal(JSON.parse(calls.at(-1).init.body).store, 331);
  const expired = async () => ({ ok: false, status: 401, text: async () => '{"message":"Unauthenticated."}' });
  await assert.rejects(ramilevy.setCart(acct, [], { fetchFn: expired }), e => e.code === 'token_expired');
});

test('ramilevy: the SMS sign-in runs the site flow through the relay, and reports the captcha honestly', async () => {
  const creds = { user: 'me@x.il', pass: '', phone: '0501234567', token: '' };
  await assert.rejects(ramilevy.login(creds, { branchId: '331' }, {}), e => e.code === 'needs_2fa', 'no relay → cannot sign in');

  // The site as it answers today: 422 asking for a captcha.
  const captcha = async () => ({ ok: false, status: 422, text: async () => JSON.stringify({ message: 'The given data was invalid.', errors: { recaptcha: ['אנא וודא שאתה לא רובוט.'] } }) });
  const otp = { configured: true, wait: async () => '123456' };
  await assert.rejects(ramilevy.login(creds, { branchId: '331' }, { fetchFn: captcha, otp }), e => e.code === 'captcha' && e.message === CAPTCHA_NOTE);

  // The flow itself, should the site accept the call: send code → wait → verify → token.
  const calls = [];
  let step = 0;
  const site = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    step++;
    return { ok: true, status: 200, text: async () => JSON.stringify(step === 1 ? { otp_required: true, phone_last_digits: '67' } : { user: { id: 77, token: 'ECOM-77' }, cart: { items: {} } }) };
  };
  const waited = [];
  const s = await ramilevy.login(creds, { branchId: '331', branchName: 'x' }, { fetchFn: site, otp: { configured: true, wait: async since => { waited.push(since); return '654321'; } } });
  assert.deepEqual([s.guest, s.token, s.userId], [false, 'ECOM-77', 77]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.url.endsWith('/api/v2/site/auth/login')));
  assert.deepEqual(calls[0].body, { username: 'me@x.il', password: null, restore_account: false, recaptcha: '', phone: '0501234567', delivery_method: 'sms', id_delivery_times: null });
  assert.equal(calls[1].body.otp_code, '654321');
  assert.equal(waited.length, 1);
  assert.ok(waited[0] instanceof Date);

  const noCode = { configured: true, wait: async () => null };
  await assert.rejects(ramilevy.login(creds, { branchId: '331' }, { fetchFn: async () => ({ ok: true, status: 200, text: async () => '{"otp_required":true}' }), otp: noCode }), e => e.code === 'needs_2fa' && /לא הגיע/.test(e.message));
  await assert.rejects(ramilevy.login(creds, { branchId: '331' }, { fetchFn: async () => ({ ok: true, status: 200, text: async () => '{"status":-3}' }), otp }), /לא מכיר/);
});

test('ramilevy: resolveDelivery takes the store, fee and first orderable date from the site\'s slot lookup', async () => {
  const supply = await fixture('ramilevy/supply-dates.json');
  const calls = [];
  const fetchFn = stub([
    ['address-autocomplete/city', { status: 200, data: [{ city_name: 'תל אביב - יפו', city_id: 1212 }] }],
    ['address-autocomplete/street', { status: 200, data: [{ street_id: 91992, street_name: 'דיזנגוף', city_id: 1212 }] }],
    ['supply/get-supply-date', supply],
    // The store list is cached for the process; the next test relies on these rows too.
    ['/api/stores', { stores: { data: [
      { name: 'אומן', city: 'ירושלים', internet_store_id: 82, delivery: 0 },
      { name: 'רמת החייל', city: 'תל אביב - יפו', internet_store_id: 412, delivery: 1 },
      { name: 'אסתר המלכה', city: 'תל אביב - יפו', internet_store_id: 1197, delivery: 0 },
      { name: 'ראשון לציון', city: 'ראשון לציון', internet_store_id: 331, delivery: 1 },
    ] } }],
  ], calls);
  const d = await ramilevy.resolveDelivery({ city: 'תל אביב', street: 'דיזנגוף', house: '50' }, null, { fetchFn });
  assert.deepEqual([d.branchId, d.branchName, d.areaId, d.deliveryFee, d.supplyDate, d.note], ['331', 'ראשון לציון', 287, 35.9, '2026-09-28', ''], 'the slot lookup names the store that actually delivers there');
  const body = JSON.parse(calls.find(c => c.url.includes('get-supply-date')).init.body);
  assert.deepEqual([body.city_id, body.street_id, body.home_num, body.city, body.showStreet, body.only_area_availability], [1212, 91992, '50', 'תל אביב - יפו', 0, false]);
});

test('ramilevy: without slots, resolveDelivery picks a delivering store in the address city from the public store list', async () => {
  const list = { stores: { data: [
    { name: 'אומן', city: 'ירושלים', internet_store_id: 82, delivery: 0 },
    { name: 'רמת החייל', city: 'תל אביב - יפו', internet_store_id: 412, delivery: 1 },
    { name: 'אסתר המלכה', city: 'תל אביב - יפו', internet_store_id: 1197, delivery: 0 },
  ] } };
  const fetchFn = stub([['/api/stores', list], ['address-autocomplete/city', { status: 200, data: [] }]]);
  const d = await ramilevy.resolveDelivery({ city: 'תל אביב', street: 'דיזנגוף', house: '50' }, null, { fetchFn });
  assert.deepEqual([d.branchId, d.branchName], ['412', 'רמת החייל']);
  assert.match(d.note, /לא נמצאה באתר/, 'says why the slot lookup gave nothing');
  const none = await ramilevy.resolveDelivery({ city: 'אילת', street: 'x', house: '1' }, null, { fetchFn });
  assert.equal(none.branchId, '331');
  assert.match(none.note, /לא נמצא סניף/);
});
