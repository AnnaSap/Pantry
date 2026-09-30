# Pantry — project facts for Claude

Household pantry list in Hebrew (RTL) with automatic ordering from Israeli supermarket chains.
Owner: Ilya. Read `README.md` for the user-facing story; this file is the facts and conventions.

## Stack

- **No build step.** `index.html` is the whole app: vanilla JS, full re-render via `innerHTML`,
  one `api()` fetch helper, tabs held in a global `tab`. Keep it that way.
- **Vercel, Hobby plan, Fluid compute.** Node functions in `api/*.js` (`(req, res)` handlers).
  A function may run **300 s at most**; `api/order.js` uses `waitUntil` from `@vercel/functions`
  to keep working after it answers, and `vercel.json` sets its `maxDuration` to 300. Runs are
  designed to be resumable because of this cap.
- **Supabase**: Postgres reached directly with `postgres.js` through the Supavisor transaction
  pooler (`POSTGRES_URL`, `prepare: false`). Supabase **Auth** only verifies sign-ins
  (`authorize()` in `lib/core/auth.js`); PostgREST and RLS are not used, so the "RLS disabled"
  warning is expected. Sign-ups are disabled in the Supabase project; the user list is the household.
- **Resend** sends every email (`lib/core/mail.js`): the list digests and the order report.
- Node 22 locally (`--env-file-if-exists=.env.local` in npm scripts). `.env.local` is git-ignored;
  get it with `vercel env pull .env.local`.

## Layout

```
api/state.js        GET state / POST mutations — thin: auth, parse, map lib/inventory onto HTTP
api/digest.js       list emails (button + weekly cron): who may ask, once-a-day claim, send
api/order.js        ordering runs: start / continue / cancel / list / detail
api/products.js     pin screen: provider catalog search, pin / unpin
api/otp.js          the phone posts verification SMSes here (OTP_SECRET bearer)
lib/core/           db.js (sql, uid), auth.js (authorize), mail.js (Resend), delivery.js (DELIVERY_* → address)
lib/names.js        normalizeName, tokenize, nameTier — shared by inventory and ordering
lib/inventory/      catalog.js (LEVELS, CATEGORIES, cleanName), quantities.js (counts, buy, thresholds),
                    items.js (readState, add / re-file / weigh / drop), seed.js (the default list),
                    lists.js (orderList), consume.js (after cooking),
                    weights.js (unit weights, units → kg), packs.js (pack sizes, units → packs), digest.js (list email body + query)
lib/ordering/       run.js (the runner, dependency-injected), report.js (the email), pick.js + match.js
                    (auto-pick), otp.js (SMS relay), browser.js (the browser runner, CLI only, playwright-core)
lib/providers/      one file per supermarket chain + index.js registry + http.js helper;
                    platforms/ holds shared engines (selfpoint.js, pricefiles.js + laibcatalog.js)
db/migrate.js       migration runner; db/migrations/NNNN_name.sql (plain SQL, idempotent)
scripts/order.js    the runner from the command line (also the "external" runner)
test/               node --test suite mirroring lib/ (test/<dir>/<module>.test.js); fixtures/ holds
                    recorded provider responses, helpers/ the test DB and a fetch stub
docs/plans/         implementation plans, committed (see Conventions)
```

## Conventions

- **Plans live in the repo.** Before a feature, write `docs/plans/YYYY-MM-DD-<slug>.md` and keep
  it current while the design changes; it is committed with the feature.
- **Tests.** `npm test` runs `node --test "test/**/*.test.js"`. Every new `lib/` module ships with
  tests at the mirrored path (`lib/inventory/items.js` → `test/inventory/items.test.js`).
  Tests that need a database run only when `TEST_POSTGRES_URL` is set (a throwaway DB;
  each test drops the public schema) and are skipped otherwise:
  `docker run -d --rm --name pantry-test-pg -p 55432:5432 -e POSTGRES_PASSWORD=test -e POSTGRES_DB=pantry_test postgres:16-alpine`
  then `TEST_POSTGRES_URL=postgres://postgres:test@localhost:55432/pantry_test npm test`.
  Run the tests before committing.
- **Migrations.** Never edit an applied migration; add the next `NNNN_name.sql`. Files must be
  idempotent (`if not exists`, `on conflict do nothing`), start with the `schema_migrations`
  table and end by inserting their own name, so they can also be pasted into the Supabase SQL
  Editor. `npm run migrate` applies what's missing.
- **Items are products**, never categories ("תבלינים" is not an item; "מלח" is). Names are unique
  ignoring case and spacing. The pantry counts **units**; weight is a per-item `unit_weight_g`
  used only when a pinned product is sold by weight. `pack_size` (lib/inventory/packs.js) is how many
  units one product holds — only eggs (12) and toilet paper (30); a run orders `ceil(units ÷ pack_size)`.
- **Quantities** (`lib/inventory/quantities.js`): "missing" is derived (`qty < min_qty`), never stored — no
  hand marks. The cart asks for `baseline_qty − qty`. Buying adds what came home (`purchase`,
  `purchaseMany`; a default row in a bulk buy applies only while the item is still on the list,
  an edited one always). Threshold/baseline edits are absolute values, refused with a Hebrew
  message when the baseline would end up under the threshold, and never touch `qty`; the
  database enforces `min_qty >= 1`, `baseline_qty >= min_qty`, `qty >= 0`.
- **After cooking** (`lib/inventory/consume.js`): the check lists' search box filters both lists client-side;
  Enter sends the line to `POST /api/state {action:'consume', line}`, which parses
  "2 עגבניות, בצל, ביצים 3" server-side (`parseLine`, `findItem`: exact → starts-with → every
  word → contains, shortest name wins), takes the amounts off (never under zero) and answers
  `{…state, consumed:{applied, unmatched}}`; undo is `{action:'adjust', items:[{id, amount}]}`.
- Hebrew for everything the household sees (UI, emails, error notes stored in the DB); English
  for code, comments and commits.
- Domain rules and their SQL live in `lib/` (functions take `sql` first); `api/` handlers do auth,
  parsing and status codes, plus the odd HTTP-bound query (the digest's once-a-day claim, the pin
  screen). Provider HTTP calls only in `lib/providers/`.
- **Never print a value from `.env.local`** (or any env file) — no `cat`, `grep` or `sed` that shows
  its lines, not even in a tool call. To check a variable, print only its name and whether it is set
  (e.g. `grep -o '^PROVIDER_[A-Z_]*=' .env.local`, or `node -e 'console.log(!!process.env.X)'`).
- Secrets only in env vars. Never log request bodies or credentials; provider errors are
  truncated to 500 chars before they are stored.

## Automatic ordering (v1)

- Manual trigger. One run at a time (partial unique index on `order_runs`). A run snapshots
  `orderList()` (lib/inventory/lists.js): the shopping list (items under their threshold) plus, once
  there is one, every item under its baseline (`topup: true`, bought up to the baseline); no
  missing item → no order. Then per enabled provider: login → build the cart from **pinned** products
  (`provider_products`) → read prices, delivery fee, totals → store per-item rows; when all
  providers are terminal the run is finalized and the report emailed once (`emailed_at` claim).
  No order is placed; the cart link is where the household approves it by hand.
- Matching: a hand pin (`provider_products.auto = false`) always wins. Otherwise the run searches
  the chain and takes the **cheapest fit** (`lib/ordering/match.js`: every word of the item's name as a
  whole word; a name that is / starts with the query beats one that contains it; the chain's
  department must agree with the pantry category when any candidate's does; then price), saves
  it as an `auto` pin and refreshes it every run. `ORDER_AUTO_PICK=0` restores pin-only runs.
  Gaps: `unpinned` (pin-only mode), `needs_weight`, `out_of_stock`, `not_found`, `error`.
- Delivery address: `DELIVERY_CITY`, `DELIVERY_STREET`, `DELIVERY_HOUSE` (+ optional
  `DELIVERY_APARTMENT/FLOOR/ENTRANCE/ZIP`). Each provider resolves its own branch and fee from it.
- Providers are enabled by `PROVIDER_<ID>_USER` + `PROVIDER_<ID>_PASS` (mode `account`), or, for a
  provider with `guest: true` (all of them), with no credentials at all (mode `guest`: the cart is
  created anonymously / priced from the catalog, but it is not the household's cart on the site;
  `PROVIDER_<ID>_GUEST=0` turns that off; guest and USER/PASS apply to `RUNNER=vercel|external` only). `PROVIDER_<ID>_ENABLED=false` (`isDisabled`) switches a
  chain off whatever else is set — Yochananof is off this way since 2026-09-27 (pick-up only, too far). `PROVIDER_<ID>_RUNNER=external`
  makes Vercel skip that provider's cart so `npm run order -- run <id>` builds it elsewhere
  (for sites that block foreign IPs). `.env.example` lists every variable.
- Provider flags read by the registry (`lib/providers/index.js`): `otp: true` — the chain signs in
  with an SMS code, so `HOUSEHOLD_PHONE` (one number for every chain) + `OTP_SECRET` count as credentials (Yochananof: the
  phone signs in; Rami Levy, `otpByEmail: true`: USER = the email, the code goes to the phone);
  `handoverToken: true` — `PROVIDER_<ID>_TOKEN`, a session token copied from the browser, counts
  too (Rami Levy's EcomToken); `account: false` — credentials are ignored (Osher Ad); `forMode(mode)`
  — the provider is a different object per mode (Keshet Teamim: SelfPoint shop / price files);
  `withMode` / `providerById(id, env)` / `enabledProviders(env)` resolve it, so never index
  `PROVIDERS` directly when about to call a provider. `fulfillment` — `'delivery'` (default),
  `'pickup'` (Yochananof: no home delivery, the fee is the pick-up fee) or `'store'` (Osher Ad:
  no online orders and no delivery, prices are for shopping at the branch, no fee); read with
  `fulfillmentOf(p)`, sent to the app in `providerSummary`, used for the fee label and the
  cart link text in the app and the report.
- `login(creds, delivery, { otp, fetchFn })`: `creds` = `{user, pass, phone, token}`;
  `otp.wait(since)` (lib/ordering/otp.js) resolves to the code the phone relayed after `since`, or null after
  two minutes, and keeps the run heartbeat alive; `otp.configured` says whether OTP_SECRET is set.
  A login error with code `needs_2fa` / `not_implemented` / `captcha` / `token_expired` makes the
  runner fall back to the chain's guest mode (note stored in `order_run_providers.error`); without a
  guest mode the provider row is `skipped`. Anything else fails the provider.
- **Captchas.** Tiv Taam, Hatzi Hinam and Rami Levy attach a reCAPTCHA token to their sign-in
  calls in the browser. The app sends the field empty and relays the site's answer; it never solves
  or spoofs a captcha (same stance as bot protection). Rami Levy is known to insist (422) → the
  token hand-over is the way in there.
- **Browser runner** (`lib/ordering/browser.js`, `PROVIDER_<ID>_RUNNER=browser`, **the default** when RUNNER is
  unset for any chain with a `browser` block — `RUNNER=vercel` puts one back on the server; Osher Ad has
  none and always runs on Vercel, since 2026-09-27): the chain is built from
  the CLI through a visible Chrome (persistent profile `~/.pantry/browser`) the household signed
  in to by hand. `pageFetch(page)` is a `fetchFn` running `fetch()` in the chain's tab (default
  credentials — `include` breaks CORS on api.yochananof.co.il), `withFetch` (providers/index.js) binds it into every
  provider call, and each account chain's `browser: { home, session(ctx, p) }` reads the page's
  session: SelfPoint / Yochananof from the `authorization` header of the site's own requests,
  Rami Levy from `localStorage.ramilevy.authuser.user.token`, Shufersal and Hatzi Hinam are
  cookie sessions (`/my-account`; `user/info`, calls sent without a bearer). A runner-`browser`
  chain is in account mode with no credentials. Signed out → the CLI waits for Enter, else
  `skipped`. Only `scripts/` imports lib/ordering/browser.js, so it stays out of the Vercel bundle.
  Same stance as below: no stealth, no captcha solving; Keshet Teamim's Cloudflare blocked the
  automated Chrome after a few visits on 2026-09-26 (reported as `blocked`). Errors from a browser
  chain go through `explainBrowserError(e, p, step)` → one Hebrew line (blocked / page timeout /
  closed tab / network / other + code, HTTP status); `npm run order -- browser` reports it per chain
  and goes on to the next (stack only with `DEBUG=1`). Pages wait for `domcontentloaded` only (Tiv Taam's full load timed out after 60 s);
  the session is then polled (`settle`, every 1 s for up to 10 s from opening) instead of fixed waits,
  and `npm run order -- browser` checks every chain in parallel (sign-in prompts take turns) and prints
  the chain's site under any failure or "not signed in" line. Each chain's tab closes when the chain is
  done (`open(p).close()`, in the check and in runs); nothing waits for Enter to close the browser.
  A tab that opens on a bot check (`pageGate` → `'check'`, "Just a moment…") gets 20 s for Chrome to pass
  it, then `onChallenge` asks the household to tick it in the tab; a block page (`'blocked'`, "Sorry, you
  have been blocked") fails at once with `code: 'blocked'`. In a run, a `blocked` browser chain with a guest
  mode is priced from it (`forMode('guest')`, note stored in `order_run_providers.error`). On 2026-09-27
  SelfPoint's Cloudflare (self-point.com) hard-blocked the automated Chrome for Victory and Keshet Teamim
  while the household's everyday Chrome got in. The household then chose an opt-in exception to "no
  stealth": `--hide-automation` on `npm run order` (browser / start / run; off by default) launches Chrome
  with `HIDE_AUTOMATION` (no `--enable-automation`, `AutomationControlled` off → `navigator.webdriver`
  false) and nothing more. Verified 2026-09-27: with the flag a fresh profile gets through Keshet Teamim's
  Cloudflare, without it the same fresh profile is blocked; a profile that was blocked before stays
  blocked even with the flag until the site's cookies are cleared. Still no captcha solving.
- Stale runs: heartbeat older than 3 min → `stale`; the app offers "המשך" which re-enters
  `continueRun`. `setCart` always replaces the provider's cart, so re-running is safe.

## Providers (facts verified 2026-09-26)

- **Tiv Taam** (`tivtaam`): SelfPoint white-label platform, retailer 1062, JSON API under
  `https://www.tivtaam.co.il/v2/`. Verified without an account: branch list, product search
  (`filters` param is JSON; a product priced at one branch may be unpriced at another, so
  search and cart use the branch serving the address), city/street lookup, the area lookup
  (`GET …/branches/:bid/areas?deliveryTypeId=1&deliveryTypeId=5&address={…}` answers **303 with
  JSON**: `branchId`, `branchName`, `deliveryAreaPrice`, `deliveryProductId`), and anonymous
  carts (`POST …/branches/:bid/carts {lines}` → 201 `{cart}`, `PATCH …/carts/:id`; a weighable
  line's `quantity` is **kg**; `unitPrice: null` means the branch doesn't sell it). Login is
  `POST /v2/retailers/1062/sessions {username,password,recaptchaHash:''}` → `Authorization:
  Bearer <token>`; login and set-area still need confirming with an account. Full call list in
  the header of `lib/providers/tivtaam.js`.
- **Rami Levy** (`ramilevy`): catalog `POST https://www.rami-levy.co.il/api/catalog {q,store,aggs:1}`
  is public. `POST https://www.rami-levy.co.il/api/v2/cart {store,isClub:0,supplyAt,items:{id:"qty"},meta:null}`
  prices any list with NO token (weight in kg; the `is_delivery:true` line is the fee, 35.9); with
  `EcomToken: <token>` it is the account's cart. Store + fee for the address:
  `api/address-autocomplete/city|street` then `POST https://www-api.rami-levy.co.il/api/v2/site/supply/get-supply-date`
  (slots per date with `storeId`, `deliveryCost`). Sign-in `POST …/site/auth/login {username:<email>,
  password:null, recaptcha, phone, delivery_method:"sms", …}` → `otp_required` → same body +
  `otp_code` → `{user:{token}}`; the site requires the recaptcha (verified 422) → see Captchas.
  Cart page `/he/basket`. Cloudflare may block Vercel's IPs → run it as `external`.
- **Shufersal** (`shufersal`): SAP Hybris. `GET https://www.shufersal.co.il/online/he/search/results?q=&limit=`
  (Accept: application/json) is public: `code`, `price.value`, `sellingMethod.code`
  (BY_UNIT / BY_PACKAGE / BY_WEIGHT, kg step = `weightIncrement`/1000), `stock.stockLevelStatus`,
  `secondLevelCategory`, `sku`; a sku or barcode as `q` finds the exact product. The cart is the
  storefront's own: cookie session from `GET /online/he/login` + `<meta name="_csrf">` token
  (`CSRFToken` header on JSON POSTs, form field otherwise; without it → 405, which v1 misread as
  "no anonymous cart"). `POST /cart/add` (JSON, kg for BY_WEIGHT), `POST /cart/remove` (empty),
  `GET /cart/load` answer an HTML fragment: `article.miglog-prod[data-product-code][data-entry-qty]`,
  a `dySyncCart` JSON blob with every line's total (weight in grams there), and
  `.miglog-cart-summary-totalprice` = total incl. the delivery fee (fee = total − lines).
  Sign-in: form POST `/online/he/j_spring_security_check` (`j_username`, `j_password`,
  `remember-me`, `CSRFToken`) → 302 (`…?error=true` on failure); `GET /my-account` is 200 only
  when signed in. Cart page `/online/he/cart/cartsummary`. Fixtures hold real fragments.
- **Yochananof** (`yochananof`): Magento 2 GraphQL at `https://api.yochananof.co.il/graphql`,
  header `store: <code>` (each pick-up branch is a store view, e.g. `s79` תל אביב; `default`
  holds nothing, no header = `s82`). `PROVIDER_YOCHANANOF_BRANCH` (code or name, `findBranch`) picks the
  pick-up branch, else the one named after `DELIVERY_CITY`; only 24 of the chain's stores are pick-up
  views (`availableStores`; e.g. תל אביב נחלת יצחק is not, 2026-09-27). `products(search:)` gives `sku`, `price_range`, `stock_status`,
  `by_kilo`, `categories`, `stock_item_config.qty_increments` (0.5 kg for produce). Guest cart:
  `createEmptyCart` + `addProductsToCart` (kg for `by_kilo`; adding an existing sku accumulates;
  the add answer's row_total lags → read the cart again). Account: `generateCustomerToken(email,
  password)` (no store header) or `sendLoginOtpV2(mobileNumber)` + `generateCustomerTokenOtp`;
  `Authorization: Bearer <jwt>`; `customerCart`, `removeItemFromCart(cart_item_uid)`,
  `updateCartItems`. Pick-up only: `setShippingMethodsOnCart(instore/pickup)` makes the site price
  the fee (15 ₪, free from 999, min order 250 on 2026-09-26); `pickup_price`,
  `pickup_price_free_threshold`, `minimum_order_amount` are on the cart. Cart page `/checkout`.
  WAF blocks odd payloads. Introspection is on.
- **Hatzi Hinam** (`hazihinam`): `https://shop.hazi-hinam.co.il/proxy/api/`. `general/init` gives an
  anonymous bearer token that owns a guest cart. Every POST body is `{Object:{…}}` (+`Paging`).
  `item/getItemsBySearch`, `item/addItemToCart {ItemId, Quantity (kg for Type 2), Type 1|2,
  IsCalculateCart}` (Quantity 0 removes), `item/getItemsInCart`, `DELETE item/removeItemsInCart`,
  `order/cartSummary` (delivery fee 35.9, minimum order 499.9 seen on 2026-09-26), `user/info`
  (`UserInfo` null for a guest). Sign-in `POST https://shop.hazi-hinam.co.il/proxy/Login` (not
  under /api, body not wrapped) `{grant_type:"password", userName, password, captchaToken, client_id:1}`
  → `{access_token}` | 400 `{error}`; the same bearer mechanism. Cart page `/checkout/cart`.
- **Keshet Teamim** (`keshetteamim`, guest) and **Osher Ad** (`osherad`): priced from the price-transparency
  portal `https://url.publishedprices.co.il` (`lib/providers/platforms/pricefiles.js`; usernames `keshet`
  and `osherad`, no password; chains 7290785400000 and 7290103152017). Login page → `csrftoken`
  meta + cookie, `POST /login/user`, `POST /file/json/dir` (DataTables params), `GET /file/d/<name>`.
  `Stores…xml` is UTF-16; `PriceFull…gz` is UTF-8 with a BOM, ~0.5–1 MB gz per store, cached in
  memory for 6 h. Keshet Teamim's own shop is SelfPoint retailer 1219 behind a Cloudflare
  challenge (every path, `/branches` and `/sessions` alike); with an account the provider becomes
  that shop (`forMode`) and needs `RUNNER=external`. Product ids differ between its two sources
  (barcode vs SelfPoint id), so pins don't carry over.
- **Victory** (`victory`): the same two-source arrangement as Keshet Teamim. Guest = price files
  from Nibit's portal `https://laibcatalog.co.il` (`platforms/laibcatalog.js`, a `source` for
  `createPriceFilesProvider`; chain 7290696200003). Its JSON API: `GET /webapi/api/getbranches?edi=`
  → `[{number,name}]` (70 branches, names only — `CITY_HINTS` in victory.js maps the ones without
  a city; used only without a Stores file), `GET /webapi/api/getfiles?edi=` →
  `[{branchNumber,fileName,fileType,fileDate,fileSize}]` (stores/pricefull/price/promofull/promo),
  file at `/webapi/<chain>/<fileName>` (gzip, UTF-8 XML, standard `<Item>` / `<Store>` with cities;
  weighed items per kg). Verified end to end on 2026-09-27. The listing is `[]` after midnight until
  the day's files appear (PriceFull stamped ~05:00) — reported as such. Account = SelfPoint retailer 1470 (from community notes);
  the shop answers Cloudflare "Attention Required" 403 even to curl from a home IP in Israel, so
  only `RUNNER=browser` (or `external`) can reach it.
- **Bot protection.** Some sites answer servers with a challenge page. `jsonFetch` detects it
  (`code: 'blocked'`) and the run reports it; the app never spoofs TLS fingerprints or uses
  stealth automation to get past it (declined 2026-09-26; the one exception is the CLI's opt-in `--hide-automation`, above). The legitimate route for such a chain
  is its published price files, or `PROVIDER_<ID>_RUNNER=external` from a home machine.
- `GET /api/products?probe=1` (and the tab's "בדיקת חיבור לסופרים מהשרת" button) reaches every
  enabled chain once from the server, so production reachability is visible without a run.
  `vercel.json` pins functions to `fra1` (closest region to Israel).
- Adding a chain: create `lib/providers/<id>.js` exporting `{id, name, site, cartUrl,
  resolveDelivery, search, login, setCart}` (shape in platforms/selfpoint.js), add it to the list in
  `lib/providers/index.js`, add fixtures + tests, document its env vars in README.
