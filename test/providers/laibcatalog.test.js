import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { laibcatalogSource, storeOfFile } from '../../lib/providers/platforms/laibcatalog.js';
import { parsePriceFull } from '../../lib/providers/platforms/pricefiles.js';

const BRANCHES = JSON.parse(readFileSync(new URL('../fixtures/victory/getbranches.json', import.meta.url), 'utf8'));
const CHAIN = '7290696200003';
const PRICE_XML = n => `<?xml version="1.0" encoding="utf-8"?><Prices><ChainID>${CHAIN}</ChainID><StoreID>${n}</StoreID><Products>
<Product><ItemCode>7290004131074</ItemCode><ItemName>חלב 3% תנובה 1 ליטר</ItemName><bIsWeighted>0</bIsWeighted><ItemPrice>${n === 9 ? '6.90' : '7.30'}</ItemPrice></Product>
<Product><ItemCode>13008</ItemCode><ItemName>עגבניה</ItemName><bIsWeighted>1</bIsWeighted><ItemPrice>6.90</ItemPrice></Product>
</Products></Prices>`;
const STORES_XML = `<Root><ChainID>${CHAIN}</ChainID><Branches>
<Branch><StoreID>009</StoreID><StoreName>הארבעה</StoreName><City>תל אביב</City></Branch>
<Branch><StoreID>052</StoreID><StoreName>אשקלון</StoreName><City>אשקלון</City></Branch>
</Branches></Root>`;

const resp = (status, body) => ({
  ok: status < 300, status, headers: { get: () => null, getSetCookie: () => [] },
  text: async () => (Buffer.isBuffer(body) ? body.toString() : body), arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(body)),
});

// The portal's JSON API, in memory. `listing` is what getfiles answers.
function portal(listing, blobs = {}, calls = []) {
  return async (url) => {
    const u = new URL(String(url));
    calls.push(u.pathname + u.search);
    if (u.pathname === '/webapi/api/getbranches') { assert.equal(u.searchParams.get('edi'), CHAIN); return resp(200, JSON.stringify(BRANCHES)); }
    if (u.pathname === '/webapi/api/getfiles') return resp(200, JSON.stringify(listing));
    const m = u.pathname.match(/^\/webapi\/(\d+)\/(.+)$/);
    if (m && blobs[decodeURIComponent(m[2])]) { assert.equal(m[1], CHAIN); return resp(200, blobs[decodeURIComponent(m[2])]); }
    return resp(404, 'no');
  };
}

test('storeOfFile reads the store number with or without a sub-chain', () => {
  assert.equal(storeOfFile('PriceFull7290696200003-001-052-20260926-0200.xml.gz'), 52);
  assert.equal(storeOfFile('PriceFull7290696200003-009-202609260200.xml'), 9);
  assert.equal(storeOfFile('whatever.gz'), null);
});

test('without a Stores file the branch list comes from getbranches, with city hints', async () => {
  const src = laibcatalogSource({ chainId: CHAIN, cityHints: { 'פלורנטין': 'תל אביב - יפו' } });
  const list = await src.stores(portal([]));
  assert.equal(list.length, 70);
  assert.deepEqual(list.find(s => s.name === 'פלורנטין'), { id: '16', name: 'פלורנטין', city: 'תל אביב - יפו', address: '' });
  assert.deepEqual(list.find(s => s.name === 'אשדוד'), { id: '8', name: 'אשדוד', city: 'אשדוד', address: '' });
});

test('a Stores file wins over getbranches; store ids lose their zero padding', async () => {
  const listing = [
    { fileName: `Stores${CHAIN}-000-20260926-0100.xml`, fileType: 'storesfull', fileDate: '2026-09-26 01:00:00' },
    { fileName: `Stores${CHAIN}-000-20260925-0100.xml`, fileType: 'storesfull', fileDate: '2026-09-25 01:00:00' },
  ];
  const calls = [];
  const list = await laibcatalogSource({ chainId: CHAIN }).stores(portal(listing, { [listing[0].fileName]: Buffer.from(STORES_XML) }, calls));
  assert.deepEqual(list.map(s => [s.id, s.city]), [['9', 'תל אביב'], ['52', 'אשקלון']]);
  assert.ok(!calls.some(c => c.includes('getbranches')));
});

test('priceFile takes the newest PriceFull of the store, gzip or not', async () => {
  const listing = [
    { fileName: `PriceFull${CHAIN}-001-009-20260925-0200.xml.gz`, fileType: 'pricefull', fileDate: '2026-09-25 02:00:00' },
    { fileName: `PriceFull${CHAIN}-001-009-20260926-0200.xml.gz`, fileType: 'pricefull', fileDate: '2026-09-26 02:00:00' },
    { fileName: `Price${CHAIN}-001-009-20260926-0300.xml.gz`, fileType: 'price', fileDate: '2026-09-26 03:00:00' },
    { fileName: `PriceFull${CHAIN}-001-052-20260926-0200.xml`, fileType: 'pricefull', fileDate: '2026-09-26 02:00:00' },
  ];
  const blobs = {
    [listing[1].fileName]: gzipSync(Buffer.from(PRICE_XML(9))),
    [listing[3].fileName]: Buffer.from(PRICE_XML(52)),
  };
  const src = laibcatalogSource({ chainId: CHAIN });
  const f9 = await src.priceFile('9', portal(listing, blobs));
  assert.equal(f9.name, listing[1].fileName);
  assert.deepEqual(parsePriceFull(f9.xml).map(i => [i.productId, i.price, i.soldBy]), [['7290004131074', 6.9, 'unit'], ['13008', 6.9, 'weight']]);
  const f52 = await src.priceFile('052', portal(listing, blobs));
  assert.equal(parsePriceFull(f52.xml)[0].price, 7.3);
  assert.equal(await src.priceFile('1', portal(listing, blobs)), null, 'no file for the store');
  await assert.rejects(src.priceFile('9', portal([])), /לא מציג כרגע אף קובץ/, 'an empty listing (as seen at midnight) says so');
});

test('the real listing (2026-09-27): every file names its branch, and the file name agrees', () => {
  const listing = JSON.parse(readFileSync(new URL('../fixtures/victory/getfiles.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(listing[0]).sort(), ['branchNumber', 'fileDate', 'fileName', 'fileSize', 'fileType']);
  assert.deepEqual([...new Set(listing.map(e => e.fileType))].sort(), ['price', 'pricefull', 'promo', 'stores']);
  for (const e of listing.filter(e => e.fileType !== 'stores')) assert.equal(storeOfFile(e.fileName), e.branchNumber, e.fileName);
  assert.equal(listing.find(e => e.fileType === 'stores').branchNumber, 0);
});
