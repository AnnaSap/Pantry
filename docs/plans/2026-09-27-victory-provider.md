# Victory as a provider

Status: merged (PR #11, 2026-09-27); price files verified against the live portal the same morning.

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

## Verified 2026-09-27 11:13 (the price files)

- `getfiles` listed 902 entries for Victory: `{branchNumber, fileName, fileType, fileDate
  ('2026-09-27 05:04:14'), fileSize ('447.79 KB')}`; types `stores` (1, branchNumber 0), `pricefull`
  (70, one per branch), `promofull` (70), `price` / `promo` (hourly deltas). It was `[]` at 00:20:
  the day's files appear during the morning (PriceFull stamped ~05:00).
- Names: `PriceFull7290696200003-001-009-20260927-050414.gz`, `Stores7290696200003-000-20260927060100-060100.gz`;
  `storeOfFile` agrees with `branchNumber` on every entry.
- `/webapi/<chain>/<fileName>` → `application/x-gzip`, UTF-8 XML without a BOM. PriceFull is the
  standard `<Root><Items><Item>` (8,254 items at store 009, 426 weighed, priced per kg,
  `UnitOfMeasure` "1 קילוגרם"); Stores is the standard `<Store>` with `City` for all but two
  (צמח, and 097 "אינטרנט"). One typo in the data: store 009's city is "תל אבית יפה".
  The `<Product>` / `<Branch>` leniency was not needed but stays harmless.
- End to end with `lib/providers/victory.js`: "תל אביב - יפו" → 016 פלורנטין (city "תל אביב");
  ירושלים → 089 מלחה, חיפה → 027 שער העליה; `search('חלב 3%')` → 7.35 / 8.9 / 10.5 …; a cart of
  2 × milk + 0.5 kg tomatoes + an unknown code → 22.15 with the unknown line marked missing.
  Stores + index load in ~1.3 s.
- Fixtures: `test/fixtures/victory/getfiles.json`, `stores.xml`, `pricefull-009.xml`,
  `pricefull-016.xml` — trimmed from the real files.

## Still to confirm

- With an account and `RUNNER=browser`: the shop loads in the household's Chrome and
  retailer 1470 is right (`npm run order -- browser`).

## Tests

`test/providers/laibcatalog.test.js` (the real `getbranches` answer and listing, plus stubbed
edge cases), `test/providers/victory.test.js` (guest pricing end to end on the real trimmed files,
mode switch, browser runner), registry lists in `index.test.js` and `ordering/browser.test.js`.
