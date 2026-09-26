// laibcatalog.co.il — Nibit's price-transparency portal (Victory, H. Cohen,
// Mahsanei HaShuk), as a source for pricefiles.js. The ASP.NET page on the
// site has a JSON API behind it:
//
//   VERIFIED with curl on 2026-09-27 (no login, no cookie):
//     GET /webapi/api/getbranches?edi=<chain>  → [{number, name}]  (Victory: 70 branches)
//     GET /webapi/api/getfiles?edi=<chain>     → [] at 00:20 on a Sunday for
//          every chain on the portal (the page said "אין קבצים להצגה" for
//          every date too) — so the entries below are not yet seen.
//
//   FROM THE OPEN-SOURCE SCRAPER (OpenIsraeliSupermarkets/israeli-supermarket-scarpers,
//   il_supermarket_scarper/scrappers/victory.py), not yet exercised here:
//     getfiles entry: {fileName, fileType ('pricefull' | 'price' | 'promo'
//          | 'promofull' | 'storesfull'), fileSize ('562.84 KB'), fileDate
//          ('2026-09-26 02:00:00')}; the listing is chain-wide whatever
//          branchNumber says; a chain without branches answers 400.
//     GET /webapi/<chain>/<fileName>           → the file (gz or plain XML)
//
// So the parsing here is lenient: a price file belongs to a store when its
// entry names the branch, or else by the store number in its file name
// (PriceFull<chain>-[<subchain>-]<store>-<date>…); a store list comes from a
// Stores file when there is one (it has the cities) and from getbranches
// otherwise (names only; `cityHints` fills in the city for names without one).

import { jsonFetch, USER_AGENT } from '../http.js';
import { decodeFile, parseStores } from './pricefiles.js';

const PORTAL = 'https://laibcatalog.co.il';

// "PriceFull7290696200003-001-052-20260926-0200.xml.gz" → 52.
export function storeOfFile(fileName) {
  const m = String(fileName || '').match(/^[A-Za-z]+\d{13}-(?:\d{3}-)?(\d{3})-\d{8}/);
  return m ? Number(m[1]) : null;
}

const typeOf = e => String(e?.fileType || '').toLowerCase() || (String(e?.fileName || '').match(/^(PriceFull|PromoFull|Price|Promo|Stores)/i)?.[1] || '').toLowerCase();
const newestFirst = (a, b) => String(b.fileDate || '').localeCompare(String(a.fileDate || '')) || String(b.fileName).localeCompare(String(a.fileName));

// { chainId, cityHints? } → a source: { stores(fetchFn), priceFile(storeId, fetchFn) }.
export function laibcatalogSource({ chainId, cityHints = {} }) {
  const api = (path, fetchFn) => jsonFetch(`${PORTAL}/webapi/api/${path}`, { query: { edi: chainId }, fetchFn, label: `laibcatalog ${path}`, timeoutMs: 60000 });
  const files = async fetchFn => { const d = await api('getfiles', fetchFn); return Array.isArray(d) ? d.filter(e => e?.fileName) : []; };

  async function download(fileName, fetchFn) {
    const res = await fetchFn(`${PORTAL}/webapi/${chainId}/${encodeURIComponent(fileName)}`, { headers: { 'user-agent': USER_AGENT } });
    if (!res.ok) throw Object.assign(new Error(`laibcatalog: הורדת ${fileName} נכשלה (HTTP ${res.status})`), { status: res.status });
    return decodeFile(await res.arrayBuffer());
  }

  return {
    async stores(fetchFn = fetch) {
      const storesFile = (await files(fetchFn).catch(() => [])).filter(e => typeOf(e).startsWith('stores')).sort(newestFirst)[0];
      if (storesFile) {
        const list = parseStores(await download(storesFile.fileName, fetchFn));
        if (list.length) return list.map(s => ({ ...s, id: String(Number(s.id) || s.id) }));
      }
      const branches = await api('getbranches', fetchFn);
      if (!Array.isArray(branches) || !branches.length) return null;
      return branches.map(b => {
        const name = String(b.name || '').trim();
        return { id: String(b.number), name, city: cityHints[name] || name, address: '' };
      });
    },

    async priceFile(storeId, fetchFn = fetch) {
      const want = Number(storeId);
      const all = await files(fetchFn);
      // Seen at midnight on 2026-09-27: the portal listed nothing for any chain.
      if (!all.length) throw Object.assign(new Error('פורטל המחירים laibcatalog.co.il לא מציג כרגע אף קובץ — נסו שוב מאוחר יותר'), { code: 'no_files' });
      const mine = all
        .filter(e => typeOf(e) === 'pricefull')
        .filter(e => Number(e.branchNumber ?? e.storeId ?? e.branch ?? storeOfFile(e.fileName)) === want)
        .sort(newestFirst);
      const f = mine[0];
      return f ? { name: f.fileName, xml: await download(f.fileName, fetchFn) } : null;
    },
  };
}
