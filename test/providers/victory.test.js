import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import victory, { files, shop, CHAIN_ID, CITY_HINTS } from '../../lib/providers/victory.js';
import { providerById, modeFor, runnerFor } from '../../lib/providers/index.js';

const BRANCHES = JSON.parse(readFileSync(new URL('../fixtures/victory/getbranches.json', import.meta.url), 'utf8'));
const PRICE_XML = `<Prices><Products>
<Product><ItemCode>7290004131074</ItemCode><ItemName>חלב 3% תנובה 1 ליטר</ItemName><bIsWeighted>0</bIsWeighted><ItemPrice>6.90</ItemPrice></Product>
<Product><ItemCode>7290010945306</ItemCode><ItemName>חלב 3% טרה 2 ליטר</ItemName><bIsWeighted>0</bIsWeighted><ItemPrice>13.90</ItemPrice></Product>
</Products></Prices>`;
const resp = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => String(body), arrayBuffer: async () => Buffer.from(body) });

// laibcatalog with the real branch list and one price file for Florentin (16).
const FILE = `PriceFull${CHAIN_ID}-001-016-20260927-0200.xml`;
const fetchFn = async url => {
  const u = new URL(String(url));
  if (u.pathname === '/webapi/api/getbranches') return resp(200, JSON.stringify(BRANCHES));
  if (u.pathname === '/webapi/api/getfiles') return resp(200, JSON.stringify([{ fileName: FILE, fileType: 'pricefull', fileDate: '2026-09-27 02:00:00' }]));
  if (u.pathname === `/webapi/${CHAIN_ID}/${FILE}`) return resp(200, PRICE_XML);
  return resp(404, 'no');
};

test('guest Victory prices the list from the price file of a store in the address city', async () => {
  const d = await victory.resolveDelivery({ city: 'תל אביב', street: 'x', house: '1' }, null, { fetchFn });
  assert.ok(Object.keys(CITY_HINTS).includes(d.branchName.split(' · ')[0]), d.branchName);
  assert.equal(d.note, '');
  // The first Tel Aviv branch in the list is הארבעה ת"א (9); ask for Florentin's file directly.
  const found = await files.search('חלב 3%', { delivery: { branchId: '16' }, fetchFn });
  assert.deepEqual(found.map(f => [f.productId, f.price]), [['7290004131074', 6.9], ['7290010945306', 13.9]]);
  const cart = await files.setCart({ branchId: '16' }, [{ productId: '7290004131074', qty: 2 }], { fetchFn });
  assert.equal(cart.subtotal, 13.8);
  assert.equal(cart.cartUrl, 'https://www.victoryonline.co.il/');
  await assert.rejects(files.search('חלב', { delivery: { branchId: '9' }, fetchFn }), /אין קובץ מחירים לסניף 9 של ויקטורי/);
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
