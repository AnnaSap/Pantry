// laibcatalog.co.il — Nibit's price-transparency portal (Victory, H. Cohen,
// Mahsanei HaShuk), as a source for pricefiles.js. The ASP.NET page on the
// site has a JSON API behind it:
//
//   VERIFIED with curl on 2026-09-27 (no login, no cookie):
//     GET /webapi/api/getbranches?edi=<chain>  → [{number, name}]  (Victory: 70 branches)
//     GET /webapi/api/getfiles?edi=<chain>     → [{branchNumber, fileName, fileType,
//          fileDate: '2026-09-27 05:04:14', fileSize: '447.79 KB'}], chain-wide (902
//          entries for Victory at 11:00). fileType: stores | pricefull | price |
//          promofull | promo. Names: PriceFull<chain>-001-<store>-<yyyymmdd>-<hhmmss>.gz;
//          the Stores file has branchNumber 0 and Stores<chain>-000-<yyyymmddhhmmss>-<hhmmss>.gz.
//          The listing is empty after midnight until the day's files are
//          published (seen `[]` at 00:20, full at 11:13; PriceFull files are stamped ~05:00).
//     GET /webapi/<chain>/<fileName>           → application/x-gzip; inside, UTF-8 XML
//          without a BOM, the standard <Root><Items><Item> (ItemCode, ItemName, ItemPrice,
//          bIsWeighted — weighed items priced per kg, UnitOfMeasure "1 קילוגרם") and
//          <Root><SubChains><SubChain><Stores><Store> (StoreID "009", StoreName, Address, City).
//
// A price file belongs to a store by the entry's branchNumber (the store
// number in the file name agrees; it is the fallback). The store list comes
// from the Stores file (it has the cities) and from getbranches only when
// there is none (names only; `cityHints` fills in a city for names without one).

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
