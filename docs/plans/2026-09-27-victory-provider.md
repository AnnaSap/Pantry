# Victory as a provider

Status: implemented on branch `victory-provider` (2026-09-27).

## What we found

- **The shop** (`https://www.victoryonline.co.il`) is a SelfPoint site, retailer **1470**
  (community notes: tomer362/SuperMarketScraping `documentation/victory_api.md`, 2026-05).
  Every request we sent — `/` and `/v2/retailers/1470/branches` — got Cloudflare's
  "Attention Required!" 403, **from a home connection in Israel too**, not just from servers.
  Same stance as for Keshet Teamim: no stealth, no fingerprint spoofing.
- **Price files**: Victory (chain 7290696200003) publishes on Nibit's portal
  `https://laibcatalog.co.il`, not on `url.publishedprices.co.il` (usernames `victory`,
  `Victory`, `victoryonline` are refused there). The ASP.NET page has a JSON API:
  - `GET /webapi/api/getbranches?edi=7290696200003` → `[{number, name}]`, 70 branches — verified.
  - `GET /webapi/api/getfiles?edi=…` → `[]` at 00:20 Israel time on Sunday 2026-09-27, for every
    chain on the portal (the HTML page also said "אין קבצים להצגה" for every date).
  - Entry shape `{fileName, fileType, fileSize, fileDate}` and the download
    `GET /webapi/<chain>/<fileName>` come from the OpenIsraeliSupermarkets scraper
    (`il_supermarket_scarper/scrappers/victory.py`) — **not yet seen by us**.

## Design

Mirror Keshet Teamim (`forMode`):

- `guest` → `createPriceFilesProvider` with a new **source** from `platforms/laibcatalog.js`.
  `pricefiles.js` now takes `source = { stores(fetchFn), priceFile(storeId, fetchFn) }`;
  the existing portal became `publishedPricesSource({ username, chainId })`, the default,
  so Osher Ad and Keshet Teamim are unchanged.
- `account` → `createSelfPointProvider({ retailerId: 1470 })`, which already has a `browser`
  block, so `PROVIDER_VICTORY_RUNNER=browser` works like for the other SelfPoint chains.

Lenient parsing, because the file side is unverified:

- A price file belongs to a store by the entry's branch field if any, else the store number
  in the file name (`PriceFull<chain>-[<sub>-]<store>-<date>…`, `storeOfFile`).
- `parsePriceFull` accepts `<Product>` as well as `<Item>`; `parseStores` `<Branch>` as well as
  `<Store>`.
- Stores come from a Stores file when the listing has one (it carries cities), else from
  `getbranches` (names only); `CITY_HINTS` in `victory.js` gives a city to branch names that
  don't contain one (Tel Aviv's "סיטי …", "פלורנטין", "דיזנגוף", …).
- City matching in `resolveDelivery` treats "תל אביב" and "תל אביב - יפו" as the same city.
- An empty listing throws a clear Hebrew error ("לא מציג כרגע אף קובץ") instead of
  "no price file for store N".

## To confirm

- In the morning: `getfiles` lists PriceFull files; their names carry the store as assumed;
  `/webapi/<chain>/<fileName>` downloads them; the XML uses `ItemCode/ItemName/ItemPrice/bIsWeighted`.
- With an account and `RUNNER=browser`: the shop loads in the household's Chrome and
  retailer 1470 is right (`npm run order -- browser`).

## Tests

`test/providers/laibcatalog.test.js` (the real `getbranches` answer as a fixture, a stubbed
listing and files), `test/providers/victory.test.js` (guest pricing end to end, mode switch,
browser runner), registry lists in `index.test.js` and `ordering/browser.test.js`.
