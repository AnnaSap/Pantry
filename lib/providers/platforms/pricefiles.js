// Price-transparency files: every Israeli chain must publish its full price
// list per store, daily, on a public portal ("חוק שקיפות המחירים"). For chains
// whose shop blocks servers (Victory, Keshet Teamim behind Cloudflare) or has
// no online shop at all (Osher Ad), this is the honest, anonymous source of
// prices: no account, no cart, the shelf price of the store nearest the
// address. A run reports such a chain as "priced from its published price
// list" and links to its site.
//
// Where the files come from is a "source" ({ stores, priceFile }); a chain
// names its portal. Two exist: the one below, and laibcatalog.js (Victory).
//
// Portal (publishedPricesSource): https://url.publishedprices.co.il — each chain has a public
// username and no password (Osher Ad: osherad, Keshet Teamim: keshet).
// Verified 2026-09-26:
//   GET  /login                      → a page with <meta name="csrftoken" content=…> and a session cookie
//   POST /login/user {r, username, password:'', csrftoken}   → 302 to /file
//   POST /file/json/dir (DataTables params, csrftoken)         → {aaData:[{fname, size, ftime}]}
//        PriceFull<chain>-<subchain>-<store>-<date>-<time>.gz  (UTF-8 XML, ~0.5–1.1 MB gz)
//        Stores<chain>-000-<date>-<time>.xml                    (UTF-16 XML)
//   GET  /file/d/<fname>             → the file
// PriceFull item: ItemCode (barcode), ItemName, ItemPrice, UnitOfMeasurePrice,
// bIsWeighted (1 = sold by weight, price per kg), Quantity, UnitOfMeasure,
// ManufacturerName | ManufactureName, PriceUpdateDate | PriceUpdateTime.

import { gunzipSync } from 'node:zlib';
import { ProviderError, USER_AGENT, money } from '../http.js';
import { tokenize } from '../../names.js';

const PORTAL = 'https://url.publishedprices.co.il';
const INDEX_TTL_MS = 6 * 3600 * 1000;

export const GUEST_NOTE = 'תומחר מקובץ המחירים הרשמי של הרשת (חוק שקיפות המחירים): מחירי המדף בסניף הקרוב, בלי משלוח ובלי עגלה באתר';

export const decodeXml = buf => {
  const b = Buffer.from(buf);
  if (b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  if (b[0] === 0xfe && b[1] === 0xff) return b.subarray(2).swap16().toString('utf16le');
  if (b.length > 3 && b[1] === 0 && b[3] === 0) return b.toString('utf16le');
  return b.toString('utf8').replace(/^﻿/, '');
};
// A downloaded file: gzip or not, UTF-8 or UTF-16 → the XML text.
export const decodeFile = buf => {
  const b = Buffer.from(buf);
  return decodeXml(b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b);
};
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}>([^<]*)</${name}>`)); return m ? m[1].trim() : ''; };

// Parses a PriceFull document into our product shape.
export function parsePriceFull(xml) {
  const out = [];
  // <Item> on most portals; some chains' files call it <Product>.
  const re = /<(Item|Product)>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(xml))) {
    const it = m[2];
    const code = tag(it, 'ItemCode');
    const name = tag(it, 'ItemName').replace(/\s+/g, ' ');
    if (!code || !name) continue;
    const price = money(tag(it, 'ItemPrice'));
    if (price == null || price <= 0) continue;
    const weighed = tag(it, 'bIsWeighted') === '1';
    out.push({
      productId: code, name, price, inStock: true,
      soldBy: weighed ? 'weight' : 'unit', weightStepKg: weighed ? 0.1 : null,
      meta: {
        barcode: code, manufacturer: tag(it, 'ManufacturerName') || tag(it, 'ManufactureName') || null,
        quantity: tag(it, 'Quantity') || null, unitOfMeasure: tag(it, 'UnitOfMeasure') || null,
        pricePerUnit: money(tag(it, 'UnitOfMeasurePrice')), updated: tag(it, 'PriceUpdateDate') || tag(it, 'PriceUpdateTime') || null,
      },
    });
  }
  return out;
}

// Parses a Stores document → [{id, name, city, address}].
export function parseStores(xml) {
  const out = [];
  const re = /<(Store|Branch)>([\s\S]*?)<\/\1>/g;
  let m;
  while ((m = re.exec(xml))) {
    const s = m[2];
    const id = tag(s, 'StoreID') || tag(s, 'StoreId');
    if (!id) continue;
    out.push({ id, name: tag(s, 'StoreName'), city: tag(s, 'City'), address: tag(s, 'Address') });
  }
  return out;
}

// Whole-word search over an item list, cheapest first.
export function searchIndex(items, q, limit) {
  const toks = tokenize(q);
  if (!toks.length) return [];
  const hits = [];
  for (const it of items) {
    const words = tokenize(it.name);
    const have = new Set(words);
    if (toks.every(t => have.has(t) || (/[\d%]/.test(t) && words.some(w => w.startsWith(t))))) hits.push(it);
  }
  return hits.sort((a, b) => a.price - b.price).slice(0, limit);
}

// A minimal cookie jar + CSRF for the portal.
async function portalSession(username, fetchFn) {
  const jar = new Map();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const take = res => { for (const c of (res.headers.getSetCookie?.() || [])) { const [kv] = c.split(';'); const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); } };
  const req = async (path, { method = 'GET', form, redirect = 'manual' } = {}) => {
    const res = await fetchFn(`${PORTAL}${path}`, {
      method, redirect,
      headers: { 'user-agent': USER_AGENT, cookie: cookieHeader(), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    take(res);
    return res;
  };
  const csrf = html => (html.match(/name="csrftoken"\s+content="([^"]+)"/) || [])[1] || '';
  const login = await req('/login');
  let token = csrf(await login.text());
  await req('/login/user', { method: 'POST', form: { r: '', username, password: '', csrftoken: token } });
  const filePage = await req('/file', { redirect: 'follow' });
  token = csrf(await filePage.text()) || token;
  if (!jar.size) throw new ProviderError('pricefiles', `הכניסה לפורטל המחירים נכשלה (${username})`);
  return {
    async list(search = '') {
      const res = await req('/file/json/dir', { method: 'POST', form: {
        sEcho: '1', iColumns: '5', sColumns: ',,,,', iDisplayStart: '0', iDisplayLength: '500',
        mDataProp_0: 'fname', mDataProp_1: 'typeLabel', mDataProp_2: 'size', mDataProp_3: 'ftime', mDataProp_4: '',
        sSearch: search, bRegex: 'false', iSortingCols: '0', cd: '/', csrftoken: token,
      } });
      const text = await res.text();
      let d; try { d = JSON.parse(text); } catch { throw new ProviderError('pricefiles', 'רשימת הקבצים בפורטל לא נקראה'); }
      return (d.aaData || []).map(r => ({ name: r.fname, size: Number(r.size) || 0, time: r.ftime || '' }));
    },
    async download(name) {
      const res = await req(`/file/d/${encodeURIComponent(name)}`, { redirect: 'follow' });
      if (!res.ok) throw new ProviderError('pricefiles', `הורדת ${name} נכשלה (HTTP ${res.status})`);
      return decodeFile(await res.arrayBuffer());
    },
  };
}

// The newest file whose name starts with `prefix` (names carry the date).
const newest = (files, prefix) => files.filter(f => f.name.startsWith(prefix)).sort((a, b) => b.name.localeCompare(a.name))[0] || null;

// url.publishedprices.co.il as a source: the newest Stores file, and the
// newest PriceFull file of a store. Each answers null when there is none.
export function publishedPricesSource({ username, chainId }) {
  return {
    async stores(fetchFn) {
      const s = await portalSession(username, fetchFn);
      const f = newest(await s.list('Stores'), `Stores${chainId}`);
      return f ? parseStores(await s.download(f.name)) : null;
    },
    async priceFile(storeId, fetchFn) {
      const s = await portalSession(username, fetchFn);
      const mine = (await s.list('PriceFull')).filter(f => f.name.startsWith(`PriceFull${chainId}-`));
      const f = mine.filter(f => f.name.includes(`-${storeId}-`)).sort((a, b) => b.name.localeCompare(a.name))[0] || null;
      return f ? { name: f.name, xml: await s.download(f.name) } : null;
    },
  };
}

export function createPriceFilesProvider({ id, name, site, username, chainId, source = publishedPricesSource({ username, chainId }), cartPath = '/', defaultCity = 'תל אביב' }) {
  const fail = (message, extra) => new ProviderError(id, message, extra);
  let storesCache = null;                 // { at, list }
  const indexes = new Map();              // storeId → { at, items, byCode, file }

  async function stores(fetchFn) {
    if (storesCache && Date.now() - storesCache.at < INDEX_TTL_MS) return storesCache.list;
    const list = await source.stores(fetchFn);
    if (!list) throw fail(`לא נמצא קובץ סניפים של ${name} בפורטל`);
    storesCache = { at: Date.now(), list };
    return list;
  }

  async function index(storeId, fetchFn) {
    const cached = indexes.get(storeId);
    if (cached && Date.now() - cached.at < INDEX_TTL_MS) return cached;
    const f = await source.priceFile(storeId, fetchFn);
    if (!f) throw fail(`אין קובץ מחירים לסניף ${storeId} של ${name}`);
    const items = parsePriceFull(f.xml);
    const entry = { at: Date.now(), items, byCode: new Map(items.map(i => [i.productId, i])), file: f.name };
    indexes.set(storeId, entry);
    return entry;
  }

  const norm = s => String(s || '').replace(/[\s\-–]+/g, ' ').trim();

  return {
    id, name, site,
    guest: true,
    cartUrl: () => `${site}${cartPath}`,

    // The chain's store in the address's city (else the first store).
    async resolveDelivery(address, session = null, { fetchFn = fetch } = {}) {
      const list = await stores(fetchFn);
      if (!list.length) throw fail(`${name}: רשימת הסניפים ריקה`);
      const city = norm(address?.city || defaultCity);
      const first = city.split(' ')[0];
      // "תל אביב" and "תל אביב - יפו" are the same city.
      const sameCity = c => Boolean(c) && (c === city || c.startsWith(city + ' ') || city.startsWith(c + ' '));
      const hit = list.find(s => sameCity(norm(s.city)) || norm(s.name).includes(city))
        || list.find(s => first.length > 2 && (norm(s.city).startsWith(first) || norm(s.name).includes(first)));
      const store = hit || list[0];
      // Some chains put a code where the city should be; show only real names.
      const cityName = /^\d+$/.test(store.city || '') ? '' : store.city;
      return { branchId: store.id, branchName: [store.name, cityName].filter(Boolean).join(' · ') || store.id, areaId: null, deliveryFee: null, minOrder: null,
               note: hit ? '' : `אין סניף של ${name} ב"${address?.city || defaultCity}" — המחירים מהסניף ${store.name || store.id}` };
    },

    async search(q, { limit = 20, delivery, fetchFn = fetch } = {}) {
      const storeId = delivery?.branchId || (await stores(fetchFn))[0]?.id;
      const ix = await index(storeId, fetchFn);
      return searchIndex(ix.items, q, limit);
    },

    // Nothing to sign in to: the price files are public. Credentials, if any
    // reach here, are ignored and the session says so.
    async login(creds, delivery) {
      const note = creds?.user && creds?.pass ? `ל${name} אין חשבון דרך האפליקציה — ${GUEST_NOTE}` : GUEST_NOTE;
      return { guest: true, token: null, userId: null, branchId: delivery?.branchId || null, branchName: delivery?.branchName || null, note };
    },

    async setCart(session, lines, { fetchFn = fetch } = {}) {
      const storeId = session?.branchId || (await stores(fetchFn))[0]?.id;
      const ix = await index(storeId, fetchFn);
      const out = lines.map(l => {
        const hit = ix.byCode.get(String(l.productId));
        const qty = Number(l.qty) || 1;
        return hit
          ? { productId: hit.productId, name: hit.name, qty, unitPrice: hit.price, lineTotal: Math.round(hit.price * qty * 100) / 100, inStock: true, note: '' }
          : { productId: String(l.productId), name: l.name || '', qty, unitPrice: null, lineTotal: null, inStock: false, note: 'לא בקובץ המחירים של הסניף' };
      });
      const subtotal = Math.round(out.reduce((s, o) => s + (o.lineTotal || 0), 0) * 100) / 100;
      return { cartId: null, cartUrl: `${site}${cartPath}`, subtotal, deliveryFee: null, discount: null, total: null, minOrder: null, lines: out,
               raw: { guest: true, priceFile: ix.file, storeId } };
    },
  };
}
