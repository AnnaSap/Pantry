import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { createPriceFilesProvider, parsePriceFull, parseStores, searchIndex, GUEST_NOTE } from '../../lib/providers/platforms/pricefiles.js';

const PRICE_XML = `﻿<Root><ChainID>7290103152017</ChainID><StoreID>001</StoreID><Items>
<Item><PriceUpdateTime>2026-01-01</PriceUpdateTime><ItemCode>7290004131074</ItemCode><ItemName>חלב 3% תנובה 1 ליטר</ItemName><ManufactureName>תנובה</ManufactureName><Quantity>1.00</Quantity><UnitOfMeasure>ליטר</UnitOfMeasure><bIsWeighted>0</bIsWeighted><ItemPrice>7.20</ItemPrice><UnitOfMeasurePrice>7.20</UnitOfMeasurePrice></Item>
<Item><ItemCode>7290010945306</ItemCode><ItemName>חלב 3% טרה 2 ליטר</ItemName><bIsWeighted>0</bIsWeighted><ItemPrice>14.40</ItemPrice></Item>
<Item><ItemCode>13008</ItemCode><ItemName>  עגבניה   </ItemName><bIsWeighted>1</bIsWeighted><ItemPrice>5.90</ItemPrice><UnitOfMeasurePrice>5.90</UnitOfMeasurePrice></Item>
<Item><ItemCode>1</ItemCode><ItemName>חלבה</ItemName><bIsWeighted>0</bIsWeighted><ItemPrice>9.00</ItemPrice></Item>
<Item><ItemCode>2</ItemCode><ItemName>בלי מחיר</ItemName><bIsWeighted>0</bIsWeighted><ItemPrice>0</ItemPrice></Item>
</Items></Root>`;
const STORES_XML = `<Root><ChainID>7290103152017</ChainID><SubChains><SubChain><Stores>
<Store><StoreID>001</StoreID><StoreName>אושר עד ראשון לציון</StoreName><Address>הסדנא 1</Address><City>ראשון לציון</City></Store>
<Store><StoreID>003</StoreID><StoreName>אושר עד תל אביב</StoreName><Address>x</Address><City>תל אביב - יפו</City></Store>
</Stores></SubChain></SubChains></Root>`;

test('parsePriceFull and parseStores read the transparency-file shapes', () => {
  const items = parsePriceFull(PRICE_XML);
  assert.equal(items.length, 4, 'a zero price is skipped');
  assert.deepEqual([items[0].productId, items[0].name, items[0].price, items[0].soldBy, items[0].meta.manufacturer, items[0].meta.pricePerUnit], ['7290004131074', 'חלב 3% תנובה 1 ליטר', 7.2, 'unit', 'תנובה', 7.2]);
  assert.deepEqual([items[2].name, items[2].soldBy, items[2].weightStepKg], ['עגבניה', 'weight', 0.1]);
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(STORES_XML, 'utf16le')]);
  const stores = parseStores(utf16.toString('utf16le').replace(/^﻿/, ''));
  assert.deepEqual(stores.map(s => [s.id, s.city]), [['001', 'ראשון לציון'], ['003', 'תל אביב - יפו']]);
});

test('searchIndex matches whole words and sorts by price', () => {
  const items = parsePriceFull(PRICE_XML);
  assert.deepEqual(searchIndex(items, 'חלב 3%', 10).map(i => i.price), [7.2, 14.4]);
  assert.deepEqual(searchIndex(items, 'חלב', 10).map(i => i.name), ['חלב 3% תנובה 1 ליטר', 'חלב 3% טרה 2 ליטר'], 'halva is not milk');
  assert.deepEqual(searchIndex(items, 'עגבניה', 10).map(i => i.productId), ['13008']);
  assert.deepEqual(searchIndex(items, '', 10), []);
});

// The portal, in memory: login page with a CSRF meta, login POST that sets a
// cookie, a DataTables listing, and file downloads (gz price file, UTF-16 stores).
function portalStub(calls = []) {
  const files = {
    'Stores7290103152017-000-20260926-080500.xml': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(STORES_XML, 'utf16le')]),
    'Stores7290103152017-000-20260925-080500.xml': Buffer.from('old'),
    'PriceFull7290103152017-001-003-20260926-080009.gz': gzipSync(Buffer.from(PRICE_XML, 'utf8')),
    'PriceFull7290103152017-001-001-20260926-080009.gz': gzipSync(Buffer.from(PRICE_XML.replace('7.20</ItemPrice>', '6.50</ItemPrice>'), 'utf8')),
  };
  const resp = (status, body, headers = {}) => ({
    ok: status < 300, status, headers: { getSetCookie: () => headers.cookies || [], get: k => headers[k] },
    text: async () => (typeof body === 'string' ? body : body.toString()), arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(body)),
  });
  return async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.endsWith('/login')) return resp(200, '<html><head><meta name="csrftoken" content="TOK1"></head></html>', { cookies: ['cftpSID=abc; Path=/'] });
    if (u.endsWith('/login/user')) {
      assert.match(init.headers.cookie, /cftpSID=abc/);
      const form = new URLSearchParams(init.body);
      return form.get('username') === 'osherad' ? resp(302, '', { cookies: ['cftpSID=logged; Path=/'] }) : resp(200, 'bad login');
    }
    if (u.endsWith('/file')) return resp(200, '<html><head><meta name="csrftoken" content="TOK2"></head></html>');
    if (u.endsWith('/file/json/dir')) {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('csrftoken'), 'TOK2');
      const s = form.get('sSearch') || '';
      return resp(200, JSON.stringify({ aaData: Object.keys(files).filter(n => n.includes(s)).map(fname => ({ fname, size: files[fname].length, ftime: '' })) }));
    }
    const m = u.match(/\/file\/d\/(.+)$/);
    if (m) { const f = files[decodeURIComponent(m[1])]; return f ? resp(200, f) : resp(404, 'nope'); }
    return resp(404, 'no route ' + u);
  };
}

test('a price-files provider picks the store in the city, searches its newest price file, and prices a guest cart', async () => {
  const p = createPriceFilesProvider({ id: 'osherad', name: 'אושר עד', site: 'https://osherad.co.il', username: 'osherad', chainId: '7290103152017' });
  const calls = [];
  const fetchFn = portalStub(calls);
  const d = await p.resolveDelivery({ city: 'תל אביב', street: 'x', house: '1' }, null, { fetchFn });
  assert.deepEqual([d.branchId, d.branchName, d.note], ['003', 'אושר עד תל אביב · תל אביב - יפו', '']);
  assert.ok(calls.some(c => c.url.includes('Stores7290103152017-000-20260926')), 'the newest stores file');

  const found = await p.search('חלב 3%', { limit: 5, delivery: d, fetchFn });
  assert.deepEqual(found.map(f => [f.productId, f.price]), [['7290004131074', 7.2], ['7290010945306', 14.4]]);
  assert.ok(calls.some(c => c.url.includes('PriceFull7290103152017-001-003-')), 'store 003\'s file');

  const before = calls.length;
  await p.search('עגבניה', { limit: 5, delivery: d, fetchFn });
  assert.equal(calls.length, before, 'the index is cached');

  const guest = await p.login({ user: '', pass: '' }, d);
  assert.deepEqual([guest.guest, guest.branchId, guest.note], [true, '003', GUEST_NOTE]);
  const withCreds = await p.login({ user: 'a', pass: 'b' }, d);
  assert.equal(withCreds.guest, true, 'credentials cannot be used: still the price files');
  assert.match(withCreds.note, /אין חשבון/);
  const cart = await p.setCart(guest, [
    { productId: '7290004131074', name: 'חלב', qty: 2, soldBy: 'unit', meta: {} },
    { productId: '13008', name: 'עגבניה', qty: 0.6, soldBy: 'weight', meta: {} },
    { productId: '404', name: 'אין', qty: 1, soldBy: 'unit', meta: {} },
  ], { fetchFn });
  assert.deepEqual([cart.subtotal, cart.deliveryFee, cart.raw.storeId], [17.94, null, '003']);
  assert.deepEqual(cart.lines.map(l => [l.productId, l.lineTotal, l.inStock]), [['7290004131074', 14.4, true], ['13008', 3.54, true], ['404', null, false]]);

  const elsewhere = await p.resolveDelivery({ city: 'אילת', street: 'x', house: '1' }, null, { fetchFn });
  assert.equal(elsewhere.branchId, '001');
  assert.match(elsewhere.note, /אין סניף/);
});

test('a wrong portal user fails clearly', async () => {
  const p = createPriceFilesProvider({ id: 'x', name: 'X', site: 'https://x.test', username: 'nobody', chainId: '1' });
  const fetchFn = async (url) => ({ ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => '<html></html>', arrayBuffer: async () => Buffer.alloc(0) });
  await assert.rejects(p.resolveDelivery({ city: 'x' }, null, { fetchFn }), /הכניסה לפורטל/);
});
