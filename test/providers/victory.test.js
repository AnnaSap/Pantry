import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import victory, { files, shop, CHAIN_ID } from '../../lib/providers/victory.js';
import { providerById, modeFor, runnerFor } from '../../lib/providers/index.js';

const BRANCHES = JSON.parse(readFileSync(new URL('../fixtures/victory/getbranches.json', import.meta.url), 'utf8'));
const fx = f => readFileSync(new URL(`../fixtures/victory/${f}`, import.meta.url));
const LISTING = JSON.parse(fx('getfiles.json'));   // trimmed from the real answer of 2026-09-27
const BLOBS = {                                     // the portal serves every file gzipped
  [LISTING.find(e => e.fileType === 'stores').fileName]: gzipSync(fx('stores.xml')),
  [LISTING.find(e => e.fileType === 'pricefull' && e.branchNumber === 9).fileName]: gzipSync(fx('pricefull-009.xml')),
  [LISTING.find(e => e.fileType === 'pricefull' && e.branchNumber === 16).fileName]: gzipSync(fx('pricefull-016.xml')),
};
const resp = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => String(body), arrayBuffer: async () => Buffer.from(body) });

// laibcatalog as seen on 2026-09-27 11:13, trimmed: its listing, Stores file and two price files.
const calls = [];
const fetchFn = async url => {
  const u = new URL(String(url));
  calls.push(u.pathname);
  if (u.pathname === '/webapi/api/getbranches') return resp(200, JSON.stringify(BRANCHES));
  if (u.pathname === '/webapi/api/getfiles') return resp(200, JSON.stringify(LISTING));
  const m = u.pathname.match(new RegExp(`^/webapi/${CHAIN_ID}/(.+)$`));
  if (m && BLOBS[decodeURIComponent(m[1])]) return resp(200, BLOBS[decodeURIComponent(m[1])]);
  return resp(404, 'no');
};

test('guest Victory prices the list from the real price file of the store in the address city', async () => {
  // Store 009 (הארבעה ת"א) is filed under "תל אבית יפה" in the Stores file; 016 is "תל אביב".
  const d = await victory.resolveDelivery({ city: 'תל אביב - יפו', street: 'x', house: '1' }, null, { fetchFn });
  assert.deepEqual([d.branchId, d.branchName, d.note], ['16', 'פלורנטין · תל אביב', '']);
  assert.ok(!calls.includes('/webapi/api/getbranches'), 'the Stores file had the cities');
  assert.equal((await victory.resolveDelivery({ city: 'ירושלים' }, null, { fetchFn })).branchName, 'מלחה · ירושלים');

  const milk = await files.search('חלב 3%', { delivery: d, fetchFn });
  assert.deepEqual(milk.map(f => [f.productId, f.price]), [['7290004131074', 7.35], ['7290114311458', 8.9], ['7290116936291', 14.7]]);
  const [tomato] = await files.search('עגבניה', { delivery: d, fetchFn });
  assert.deepEqual([tomato.productId, tomato.price, tomato.soldBy], ['7290016945034', 14.9, 'weight'], 'per kg');

  const cart = await files.setCart({ branchId: '16' }, [{ productId: '7290004131074', qty: 2 }, { productId: '7290016945034', qty: 0.5 }, { productId: '404', qty: 1 }], { fetchFn });
  assert.deepEqual([cart.subtotal, cart.raw.priceFile], [22.15, 'PriceFull7290696200003-001-016-20260927-050142.gz']);
  assert.deepEqual(cart.lines.map(l => [l.lineTotal, l.inStock]), [[14.7, true], [7.45, true], [null, false]]);
  assert.equal(cart.cartUrl, 'https://www.victoryonline.co.il/');

  // Another store, another price for the same tomato.
  const [t9] = await files.search('עגבניה', { delivery: { branchId: '9' }, fetchFn });
  assert.equal(t9.price, 16.9);
  await assert.rejects(files.search('חלב', { delivery: { branchId: '1' }, fetchFn }), /אין קובץ מחירים לסניף 1 של ויקטורי/);
});

test('with an account Victory is its SelfPoint shop (retailer 1470), built off-Vercel', () => {
  const env = { PROVIDER_VICTORY_USER: 'u', PROVIDER_VICTORY_PASS: 'p' };
  assert.equal(modeFor(victory, env), 'account');
  assert.equal(providerById('victory', env), shop);
  assert.equal(providerById('victory', { PROVIDER_VICTORY_RUNNER: 'vercel' }), files);
  assert.equal(shop.cartUrl(), 'https://www.victoryonline.co.il/cart');
  assert.equal(runnerFor(victory, { PROVIDER_VICTORY_RUNNER: 'browser' }), 'browser');
  assert.equal(modeFor(victory, { PROVIDER_VICTORY_RUNNER: 'browser' }), 'account');
});
