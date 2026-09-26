# Plan: group `lib/` by domain

## Why

`lib/` had nine loose modules next to two folders. They belong to three concerns (the pantry,
ordering, infrastructure) but sat side by side. `lib/pantry.js` mixed the DB client, the auth
check, the category list and the order query. Part of the domain still lived in handlers:
`api/state.js` held the default list, `seed()`, `readState()` and raw SQL for add / re-file /
weigh / drop, and `api/digest.js` held the email body. None of that was reachable from tests.

## Layout

```
lib/core/         db.js (sql, uid), auth.js (authorize), mail.js, delivery.js
lib/names.js      normalizeName, tokenize, nameTier
lib/inventory/    catalog.js, quantities.js (was inventory.js), items.js, seed.js, lists.js,
                  consume.js, weights.js, digest.js
lib/ordering/     run.js, report.js, pick.js, match.js, otp.js, browser.js
lib/providers/    index.js, http.js, <chain>.js; platforms/selfpoint.js, platforms/pricefiles.js
test/             mirrors lib/: core/, inventory/, ordering/, providers/, db/, names.test.js
```

- `lib/pantry.js` split four ways: `core/db.js`, `core/auth.js`, `inventory/catalog.js`,
  `inventory/lists.js`.
- `lib/names.js` holds the name helpers that inventory (consume), ordering (match) and the
  price-file search all use, so inventory no longer imports from ordering. `aliasesOf` stays in
  `inventory/weights.js` because it reads the produce table; moving it would create an import
  cycle.
- `shoppingList()` had no callers since the order runner switched to `orderList()`; deleted.
- `api/state.js` → `inventory/items.js` (readState, touch, addItem, setCategory, setWeight,
  dropItem) + `inventory/seed.js` (DEFAULTS, baselineFor, seed, seedIfEmpty). Refusals are
  `InventoryError`s, like `quantities.js`. An unknown category or a bad weight now also answers
  with a Hebrew `message` and the state; the `error` codes are unchanged.
- `api/digest.js` → `inventory/digest.js` (compose, digestItems). The handler keeps the
  CRON_SECRET / session check and the once-a-day `digest_log` claim.
- `providers.test.js` split into `providers/{index,http,tivtaam,ramilevy}.test.js`, with the
  shared fetch stub in `test/helpers/stub.js`.
- `node_modules/postgres` was committed by an early upload; it is no longer tracked.
  The package is now named `pantry`.

## Not changed

`index.html` (one file, no build step), `api/` filenames and `vercel.json`, migrations.
`lib/ordering/browser.js` is still imported only by `scripts/`, so playwright-core stays out
of the Vercel bundle.

## Tests

New: `core/auth.test.js`, `inventory/items.test.js` (seed, add, duplicates, re-file, weight
bounds, drop; DB-backed), `inventory/digest.test.js` (compose for a check list and the cart,
escaping; digestItems DB-backed), `names.test.js` (moved from weights / match).
