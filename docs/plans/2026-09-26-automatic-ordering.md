# Automatic ordering of missing pantry items (v1: build & compare carts)

> Status: implemented on branch `auto-ordering` (2026-09-26). Migration order in the code is
> 0001 baseline → 0002 concrete items → 0003 ordering, so the weight backfill also covers the
> split produce names. `npm test` runs `node --test --test-concurrency=1` because the DB tests
> share one throwaway schema.
> Update (same day): Tiv Taam accepts anonymous carts, so the provider has a **guest mode** —
> with no credentials it still builds and prices a cart at the branch serving the address
> (verified end to end locally against the live site); the account-linked cart needs a login.
> Later the same day: (1) matching became **cheapest-fit** — an item without a hand pin gets the
> cheapest product whose name fits (`lib/match.js`), saved as an `auto` pin (migration 0004);
> (2) Rami Levy prices from its public catalog as a guest; (3) three more chains — Shufersal
> (catalog), Yochananof (Magento guest cart), Hatzi Hinam (anonymous-token guest cart with the
> site's delivery fee and minimum order). All five verified in one local run.
> Then: a shared SelfPoint factory (`selfpoint.js`), a `blocked` error for bot-protection pages,
> a server-side reachability probe, `fra1` region, and two chains from the official
> price-transparency portal (Keshet Teamim, Osher Ad — `pricefiles.js`). Spoofing TLS fingerprints
> / stealth automation to get past Cloudflare on Victory and Keshet Teamim was declined.

## Context

The app keeps a shopping list (items whose quantity dropped under their threshold). Today someone
copies that list into a supermarket website by hand. This feature builds the online cart at every
configured supermarket chain ("provider") from the shopping list, records prices, gaps, delivery
cost and totals per provider in the DB, emails a comparison, and shows it on a new page in the app
with a link to each provider's cart so the household finishes the order there by hand.
No order is placed by the system in v1.

Decisions taken with the user (2026-09-26):
- **Matching is pin-first.** Each pantry item must be mapped to a concrete product per provider
  before a run; the mapping stores the provider's precise product name/id. Unmapped items are
  reported as gaps, not searched at run time. (The item's own pantry name is left untouched; the
  precise name lives on the mapping row.)
- **Vercel Hobby plan**: a background function may run 300 s at most. Runs are resumable.
- **Migrations**: plain-SQL files in `db/migrations/` applied by a tiny in-repo runner.
- Trigger is manual. Rami Levy (SMS 2FA) is wired as a provider module but its login is v2.
- **Plans live in the repo**: `docs/plans/YYYY-MM-DD-<slug>.md`, committed with the feature. This
  plan is copied there as the first entry. CLAUDE.md says so.
- **Tests**: `npm test` = `node --test test/`. Every new `lib/` module gets tests; DB-backed tests
  run only when `TEST_POSTGRES_URL` is set (skipped otherwise). CLAUDE.md says so.
- **Weighable products** (produce): the pantry counts units (3 tomatoes); supermarkets sell by kg.
  The backend converts units → kg at run time from a per-item weight; the pantry lists keep
  showing units, the order cart shows kg (see §5b). Default weights are looked up and hardcoded.
- **Delivery address comes from env vars** (`DELIVERY_*`, §9); each provider resolves its
  delivery branch/area and fee from it. No per-provider branch/store env vars.
- **Items are products, not categories.** Baseline entries like `פירות`, `תבלינים`, `רטבים`,
  `קטניות`, `שימורים (תירס/טונה)` are split into concrete products by a data migration and in the
  seed list (§2b), because a category cannot be pinned to one product or priced.

Research facts (verified 2026-09-26 with curl):
- **Tiv Taam** = SelfPoint white-label platform, retailer id 1062, same-origin JSON API
  `https://www.tivtaam.co.il/v2/retailers/1062/...` (AngularJS front). Public, no auth:
  `GET /v2/retailers/1062/branches` (48 branches), product search
  `GET /v2/retailers/1062/branches/:bid/products?query=חלב&from=0&size=20` → `{total, products:[{id,
  names:{'1':{short,long}}, branch:{regularPrice,isOutOfStock,isActive,isVisible,branchProductId},
  isWeighable, soldBy, family:{names,categoriesPaths}, image, barcode}]}` (filter
  `branch.isActive`/`isVisible` true). Login `POST /v2/retailers/1062/sessions`
  `{username,password,recaptchaHash}` (retailer config shows no captcha keys). Cart lines are
  `{quantity, soldBy, retailerProductId, type, isCase}`; delivery fees
  `POST .../branches/:bid/carts/:cartId/_delivery-fees`. Exact session header + cart-save call:
  DevTools spike (task 1 below).
- **Rami Levy**: `POST https://www.rami-levy.co.il/api/catalog {q,store,aggs:1}` works with no auth
  → `{data:[{id,name,barcode,price:{price},department,available_in:[storeIds]}]}`. Cart:
  `POST https://www.rami-levy.co.il/api/v2/cart {store,isClub:0,supplyAt,items:{id:qty},meta:null}`
  with `Authorization: Bearer` + `ecomtoken` headers; response has price/discount and a
  delivery-fee line (`is_delivery`). Auth lives at `www-api.rami-levy.co.il/api/v2/site/auth/login`
  with phone/email OTP. Cloudflare may block non-Israeli IPs (Vercel runs abroad) → v2 risk.

## Layout

```
CLAUDE.md                         project facts (user asked for it): stack, Vercel Hobby (300 s, Fluid, waitUntil),
                                  Supabase (Postgres via POSTGRES_URL pooler, Auth only for sign-in, no RLS/PostgREST),
                                  Resend, env var table, migrations workflow, provider facts above, conventions
                                  (no build step, Hebrew RTL, full re-render, idempotent SQL), how to add a provider
.gitignore                        node_modules/, .env*, .idea/  — and `git rm -r --cached node_modules` (37 tracked files)
docs/plans/2026-09-26-automatic-ordering.md   this plan, committed; future plans go next to it
test/*.test.js                    node --test suite (see §9)
db/migrate.js                     runner: applies db/migrations/*.sql not yet in schema_migrations
db/migrations/0001_baseline.sql   today's schema.sql, unchanged content (items, checks, digest_log, upgrades)
db/migrations/0002_concrete_items.sql   splits category-like baseline items into products (§2b)
db/migrations/0003_ordering.sql   the tables below + items.unit_weight_g (+ default weights backfill)
lib/weights.js                    toKg(units, unitWeightG, step) + DEFAULT_UNIT_WEIGHTS table (§5b)
lib/delivery.js                   deliveryAddress() from DELIVERY_* env vars, validated once
lib/pantry.js                     unchanged + export `shoppingList()` (missing items with buy qty)
lib/mail.js                       `sendMail({subject,text,html})` extracted from api/digest.js
lib/providers/index.js            registry: PROVIDERS = {tivtaam, ramilevy}; `enabledProviders()` from env
lib/providers/tivtaam.js          SelfPoint implementation
lib/providers/ramilevy.js         search only in v1; login/cart throw 'needs 2FA (v2)'
lib/ordering/run.js               the runner: startRun / continueRun / per-provider steps
lib/ordering/report.js            email composition (text+html) for a finished run
scripts/order.js                  CLI: `search <provider> <q>`, `branches`, `login`, `run <id>` — same lib/ordering/run.js
                                  off-Vercel (spike tool now; escape hatch for Cloudflare-blocked providers later)
api/order.js                      POST start/continue/cancel, GET list/detail (auth: authorize())
api/products.js                   GET provider catalog search for the pin screen; POST pin/unpin
index.html                        new tab "הזמנות" (runs list, run detail, pin screen)
vercel.json                       functions: api/order.js maxDuration 300
package.json                      + @vercel/functions; scripts.migrate = "node db/migrate.js"
README.md                         migrations section replaces "paste schema.sql"; ordering setup
schema.sql                        deleted (moved to 0001_baseline.sql)
```

## 1. Migrations

`db/migrate.js` (≈40 lines): connects with `POSTGRES_URL` (reuse `sql` from lib/pantry.js),
`create table if not exists schema_migrations (name text primary key, applied_at timestamptz
default now())`, lists `db/migrations/*.sql` sorted, skips applied, runs each inside
`sql.begin()` via `sql.unsafe(text)`, inserts its name, prints applied/skipped, `sql.end()`.
`package.json`: `"migrate": "node --env-file-if-exists=.env.local db/migrate.js"` (Node 22 is
installed locally). README: `vercel env pull .env.local` → `npm run migrate`. Files stay paste-able
in the SQL editor: each file starts with the `create table if not exists schema_migrations` line and
ends with `insert into schema_migrations (name) values ('000N_x.sql') on conflict do nothing;`,
so pasting records it too. No `create index concurrently` (not allowed in a transaction).
`0001_baseline.sql` = current schema.sql verbatim (already idempotent, so existing installs are
safe) with a header comment. `schema.sql` is removed.

## 2. Schema (`0003_ordering.sql`)

```sql
-- units → kg for produce: how much one pantry unit weighs. null = unknown (a gap if the pinned
-- product is sold by weight). Seeded for the baseline produce items (see lib/weights.js).
alter table items add column if not exists unit_weight_g integer check (unit_weight_g > 0);

-- one row per pantry item per provider: the pinned product ("pin first")
create table provider_products (
  provider       text not null,                 -- 'tivtaam' | 'ramilevy'
  item_id        text not null references items(id) on delete cascade,
  product_id     text not null,                 -- provider's product id (retailerProductId / rami id)
  product_name   text not null,                 -- the precise name, as the provider spells it
  query          text not null default '',      -- what the user searched to find it (re-search seed)
  unit_price     numeric(10,2),                 -- last seen price
  sold_by        text not null default 'unit',  -- 'unit' | 'weight': how the pinned product is sold
  weight_step_kg numeric(6,3),                  -- provider's weight resolution (e.g. 0.1), for weight products
  meta           jsonb not null default '{}',   -- barcode, image, branchProductId, isWeighable…
  pinned_at      timestamptz not null default now(),
  primary key (provider, item_id)
);

create table order_runs (
  id            text primary key,               -- uid()
  status        text not null default 'running' check (status in ('running','done','failed','stale')),
  started_by    text not null default '',       -- email of the signed-in user (authorize() returns it)
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  heartbeat_at  timestamptz not null default now(),
  item_count    integer not null default 0,     -- shopping-list size at start
  snapshot      jsonb not null default '[]',    -- [{item_id,name,qty,unit,category}] as of start
  best_provider text,                           -- lowest total among providers that finished
  emailed_at    timestamptz,                    -- claimed with `update … where emailed_at is null returning id`
  error         text
);
-- concurrency guard: a second start while one run is running fails with 23505 → 409
create unique index order_runs_one_active on order_runs ((true)) where status = 'running';

create table order_run_providers (               -- one cart per provider per run
  run_id        text not null references order_runs(id) on delete cascade,
  provider      text not null,
  runner        text not null default 'vercel',  -- who executes it: 'vercel' | 'external' (PROVIDER_X_RUNNER)
  status        text not null default 'pending'  -- pending → login → cart → pricing → done | failed | skipped
                check (status in ('pending','login','cart','pricing','done','failed','skipped')),
  step          text not null default '',        -- human progress line, Hebrew ("מוסיף 12/27…")
  progress      integer not null default 0,      -- items processed so far (UI: progress/item_count)
  cart_id       text,
  cart_url      text,                            -- link for the manual approval
  branch        text,                            -- store/branch name used
  matched_count integer not null default 0,
  gap_count     integer not null default 0,
  subtotal      numeric(10,2),
  delivery_fee  numeric(10,2),
  discount      numeric(10,2),
  total         numeric(10,2),
  min_order     numeric(10,2),
  raw           jsonb not null default '{}',     -- provider's cart response, for debugging
  error         text,
  started_at    timestamptz, finished_at timestamptz,
  primary key (run_id, provider)
);

create table order_run_items (                   -- one row per item per provider
  run_id        text not null,
  provider      text not null,
  item_id       text not null,
  item_name     text not null,
  wanted_qty    integer not null,
  status        text not null                    -- 'matched' | 'unpinned' | 'needs_weight' | 'out_of_stock' | 'not_found' | 'error'
                check (status in ('matched','unpinned','needs_weight','out_of_stock','not_found','error')),
  product_id    text, product_name text,
  sold_by       text not null default 'unit',    -- 'unit' | 'weight'
  qty           numeric(10,3),                   -- what went into the cart: units, or kg when sold_by='weight'
  unit_price    numeric(10,2),                   -- per unit, or per kg
  line_total    numeric(10,2),
  note          text,                            -- e.g. "3 יח׳ × 150 ג׳ ≈ 0.5 ק"ג", "מוגבל ל-3 יחידות"
  primary key (run_id, provider, item_id),
  foreign key (run_id, provider) references order_run_providers(run_id, provider) on delete cascade
);

create index order_runs_started_idx on order_runs (started_at desc);
```

All statements `if not exists`. `otp_codes` (SMS codes pushed from the phone, `POST /api/otp` with a
shared secret) is **not** created in v1; it becomes `0004_otp.sql` in v2 together with
`login(creds, {otp})` on the Rami Levy provider.

Gap semantics: `unpinned` (no mapping), `needs_weight` (pinned product sold by weight but the item
has no `unit_weight_g`), `not_found` (pinned product no longer exists), `out_of_stock`, `error`.
`gap_count` = rows not `matched`.

## 2b. Items are products (`0002_concrete_items.sql`, `DEFAULTS` in api/state.js)

The seed list and the category-mapping block in `0001_baseline.sql` (kept verbatim there) contain
entries that are categories or "either/or" pairs. They are replaced by concrete products, same
category/level, in both `DEFAULTS` (new installs) and a data migration (existing installs):

| today | becomes |
| --- | --- |
| פירות (יח׳ "סוג") | תפוחים, בננות, תפוזים |
| חלבון קפוא (יח׳ "מנות") | חזה עוף קפוא, דג קפוא |
| קוסקוס / בורגול | קוסקוס, בורגול |
| קטניות | עדשים, חומוס (גרגרים) |
| שימורים (תירס/טונה) | תירס בשימורים, טונה בשימורים |
| רטבים | קטשופ, מיונז, חרדל |
| תבלינים | מלח, פלפל שחור, פפריקה, כמון |
| קפה / תה | קפה, תה |
| נייר אפייה / אלומיניום | נייר אפייה, נייר אלומיניום |
| לחם (מקפיא) | לחם (category `frozen` already says where it lives) |

Migration rule, idempotent: for each old name that exists, insert the new names that don't
(`on conflict (lower(name)) do nothing`, copying `min_qty`, `baseline_qty`, `qty`, `missing`,
`category`, `level`, `sort_order`), then delete the old row. Items the household added or renamed
themselves are untouched. `unit` values `סוג`/`מנות` disappear with their rows. New names get
`unit_weight_g` from the defaults table where it applies (תפוחים, בננות, תפוזים).

## 3. Provider interface (`lib/providers/*.js`)

Plain module exporting one object; the registry validates the shape at import.

```js
export default {
  id: 'tivtaam', name: 'טיב טעם', site: 'https://www.tivtaam.co.il',
  env: ['PROVIDER_TIVTAAM_USER', 'PROVIDER_TIVTAAM_PASS'],       // enabled iff all set
  cartUrl: ()  => 'https://www.tivtaam.co.il/cart',              // link for manual approval
  resolveDelivery: async (address, session?) => ({ branchId, branchName, areaId, deliveryFee?, minOrder? }),
                                           // from DELIVERY_* (lib/delivery.js); public endpoints when
                                           // possible, else with the session; cached per instance
  search:  async (q, {limit, delivery}) => [{ productId, name, price, inStock, soldBy:'unit'|'weight',
                                    weightStepKg, meta }],     // catalog of the resolved branch; no login
  login:   async (creds, delivery) => session, // {token, userId, branchId, cartId?} — opaque to the runner;
                                           // sets the account's delivery area/branch to the address
  setCart: async (session, lines) => cart, // lines: [{productId, qty, soldBy, meta}] (qty in kg when
                                           // soldBy='weight') → REPLACES the online cart
                                           // cart: {cartId, cartUrl, subtotal, deliveryFee, discount,
                                           //        total, minOrder, lines:[{productId, qty, unitPrice,
                                           //        lineTotal, inStock, name, note}], raw}
};
```
- Only `search` runs without credentials (pin screen). `login`+`setCart` need env creds.
- `setCart` *replaces* the whole cart (clear, then add) so a re-run is idempotent, then re-reads
  the cart and delivery fee so prices come from the provider, not the mapping cache.
- `lib/providers/index.js`: `PROVIDERS` map, `enabledProviders()` (creds present),
  `providerById(id)`. Adding a chain = one new file + one line in the map.
- Shared `lib/providers/http.js`: `jsonFetch(url, {method, headers, body, timeoutMs})` with a
  browser-like User-Agent and a 20 s timeout; every provider error is wrapped with the provider id.
- **tivtaam.js** (SelfPoint): base `https://www.tivtaam.co.il/v2/retailers/1062`;
  `resolveDelivery` = `GET /v2/addresses/cities?…` + `/v2/addresses/streets?…` → area → branch
  (`POST /v2/retailers/:rid/users/:uid/set-area {areaId, branchId, deliveryTypeId…}` once logged
  in), and `POST …/carts/:cartId/_delivery-fees` for the fee; `search` = `GET
  /branches/:bid/products` with `query`, `size`, filters `branch.isActive/isVisible` on the resolved
  branch; `login` = `POST /sessions {username,password}`; cart calls per the spike.
- **ramilevy.js**: `search` = `POST /api/catalog` with `store` resolved from the address (store
  lookup endpoint in the spike; until then the catalog's `available_in` list); `login`/`setCart`
  throw `{code:'needs_2fa'}` → the provider row is `skipped` with that note. Registry treats it as
  enabled only if `PROVIDER_RAMILEVY_USER` is set, so v1 installs simply don't set it.

## 4. Run lifecycle (`lib/ordering/run.js`) and `api/order.js`

- `POST /api/order {action:'start'}` → `authorize(req)` (extended to return `email`); stale sweep
  first (below); insert catches `23505` from `order_runs_one_active` → `409 {error:'running', id}`;
  `503` when no provider is enabled; `400` on an empty list; build the snapshot from `shoppingList()` (items with `missing`, qty =
  `max(1, baseline_qty - qty)` — same rule as `buyText` in api/digest.js); insert `order_runs`
  + one `order_run_providers` row per enabled provider; respond `202 {id}`; then
  `waitUntil(continueRun(id))` (`@vercel/functions`). `vercel.json` sets `maxDuration: 300`.
- `continueRun(id, {runner:'vercel'})`: claims provider rows with matching `runner` that are not
  `done/failed/skipped`, in sequence:
  `login` (with the delivery address; provider row gets `branch`) → `cart` (build lines from
  `provider_products` for the snapshot; unpinned → item rows `unpinned`; weight conversion §5b) →
  `setCart` → `pricing` (write item rows from the cart response, delivery fee for the address,
  totals, cart_url) → `done`. Missing/invalid `DELIVERY_*` → `503` at start, before any run row. Between steps: update `status/step`, bump `order_runs.heartbeat_at`. Any throw →
  provider `failed` with `error` (message truncated to 500 chars, never request bodies or
  credentials), continue to the next provider. Every 5 items re-read `order_runs.status` so
  `{action:'cancel', id}` (sets `failed`, error `cancelled`) stops it. `finalizeRun(id)` when all
  provider rows are terminal: run `done` (or `failed` if none succeeded), `best_provider`,
  `finished_at`, then claim `emailed_at` and `sendReport(id)` — whoever finishes the last provider
  finalizes, which is what lets a Vercel-run provider and an `external`-run provider share one run.
- **Timeout/crash safety** (Hobby 300 s): GET handlers and `start` run a sweep that marks a run
  `stale` when `status='running'` and `heartbeat_at` is older than 3 min. `POST {action:'continue',
  id}` re-enters `continueRun` on a `stale` run (providers left mid-way restart from `login`;
  `setCart` replaces the cart, so this is safe). The UI shows "המשך" on stale runs. `getDeadline()`
  from `@vercel/functions` is checked before each provider; with under 30 s left the run stays
  `running` with `step='ממתין להמשך'` and the UI auto-continues once on the next poll.
- **Off-Vercel execution** (for Cloudflare-blocked providers later): `PROVIDER_X_RUNNER=external`
  makes the provider row `runner='external'`; Vercel skips it, and `scripts/order.js run <id>` on
  another machine (needs `POSTGRES_URL` + creds) runs the same `continueRun(id,{runner:'external'})`.
  A polling worker is v2; v1 ships only the CLI.
- `GET /api/order` → `{runs:[…last 20 with provider summaries], providers:[{id,name,enabled}],
  running:bool}`; `GET /api/order?id=` → run + providers + items. Both `no-store`.
- `DELETE`-style removal is not needed in v1.

## 5. Pin screen (`api/products.js`)

- `GET /api/products?provider=tivtaam&q=חלב%203%25` → `provider.search(q,{limit:20})` (auth’d).
- `POST /api/products {action:'pin', provider, item_id, product}` upserts `provider_products`
  (stores `product_id`, the precise `product_name`, `query`, `unit_price`, `meta`);
  `{action:'unpin', provider, item_id}` deletes. `GET /api/products?pins=1` returns all mappings
  keyed `provider:item_id` so the app can show which items are still unmapped.
- Optional bulk helper `{action:'suggest', provider}`: for every unpinned shopping-list item run
  `search(item.name,{limit:5})` and return candidates so the user pins quickly (the search itself
  is public; no cart side effects).
- `POST /api/state {action:'setWeight', id, grams}` (in api/state.js, next to `bump`) sets
  `items.unit_weight_g`; `readState()` returns it as `unitWeightG`.

## 5b. Units → kg (`lib/weights.js`)

- The pantry keeps counting **units** everywhere it does today (checks, thresholds, baseline, the
  shopping list, the digest emails). Nothing about `qty`/`min_qty`/`baseline_qty` changes.
- Each item may carry `unit_weight_g` = the weight of one pantry unit. No env vars: the defaults
  are a constant table in `lib/weights.js`, keyed by normalised item name (singular/plural both
  match), applied by `0003_ordering.sql` to existing items whose name matches and by `seed()`
  (api/state.js) to new installs; the pin screen also prefills from it. Sources: USDA medium
  sizes and produce weight tables (measuringhow.com, weightofstuff.com, scaleforgram.com),
  rounded, with Israeli sizes where they differ (cucumbers here are the small Beit Alpha type):

  | item | g | item | g | item | g |
  | --- | --- | --- | --- | --- | --- |
  | עגבנייה | 130 | מלפפון | 110 | בצל | 150 |
  | לימון | 100 | תפוח | 180 | בננה | 120 |
  | תפוז | 180 | קלמנטינה | 80 | אגס | 170 |
  | פלפל | 150 | גזר | 80 | תפוח אדמה | 170 |
  | בטטה | 250 | קישוא | 200 | חציל | 350 |
  | אבוקדו | 200 | שום (ראש) | 50 | חסה | 500 |
  | כרוב | 900 | כרובית | 800 | ברוקולי | 500 |
  | אפרסק / נקטרינה | 150 | שזיף | 60 | קיווי | 80 |
  | מנגו | 350 | רימון | 300 | אשכולית | 250 |
  | מלון | 1500 | אבטיח | 4000 | ענבים (אשכול) | 500 |
  | סלק | 100 | כרישה | 250 | בצל ירוק / כוסברה / פטרוזיליה (צרור) | 80 |

  Anything not in the table stays `null` until the user sets it (edit mode or the pin screen).
- `toKg(units, unitWeightG, stepKg = 0.1)` = `ceil(units × g / 1000 / step) × step` — rounds **up**
  to the provider's weight step so the order never under-buys. Pure, tested.
- At run time: pinned product `sold_by='unit'` → `qty = wanted_qty` units. `sold_by='weight'` →
  needs `unit_weight_g`; missing → gap `needs_weight`; else `qty = toKg(...)`, `unit_price` is
  the price per kg, `line_total = kg × price`, `note = "3 יח׳ × 150 ג׳ ≈ 0.5 ק"ג"`.
- `sold_by`/`weight_step_kg` come from the provider at pin time (SelfPoint: `isWeighable`,
  `soldBy`, `unitResolution`; Rami Levy: `unit`/`multiplication`), stored on the mapping row.
- **UI**: the pin screen asks for the unit weight when a weight-sold product is pinned for an item
  without one (prefilled from the default, editable; a stepper in edit mode too, "משקל יחידה
  (גרם)", only shown for items with a weight-sold pin or a default). The run detail shows the kg
  quantity as the truth: `0.5 ק"ג · ₪6.90/ק"ג · ₪3.45` with the units in the note. The shopping
  list tab keeps units and adds `≈ 0.5 ק"ג` in small text when the item has a unit weight.

## 6. Email (`lib/ordering/report.js`, `lib/mail.js`)

Extract the Resend call from `api/digest.js` into `lib/mail.js` (`sendMail`, reads
`RESEND_API_KEY/DIGEST_TO/DIGEST_FROM`); api/digest.js switches to it (no behaviour change).
Report = Hebrew RTL HTML in the digest's inline style: subject `השוואת הזמנה · N פריטים · הזול:
טיב טעם ₪123`; a comparison table (provider, matched/gaps, subtotal, delivery, total, cheapest
highlighted amber), per-provider gap list, a button per provider "לעגלה ב<שם>" (cart_url) and
"לפרטי ההזמנה" → `${APP_URL}/#orders/<id>`. Sent once per run (`order_runs.finished_at` set
before sending; a send failure is logged in `error`, the run stays `done`).

## 7. App (`index.html`)

Following the existing patterns (global `tab`, `goTab`, full re-render, `api()` helper,
`mailList()` for busy-button + note):
- 4th nav entry `['orders','הזמנות']` (line ~666); `render()` branch `tab === 'orders' ?
  orders() : …` (line ~658); `header()` gets a title for it. Sub-view state: `ordersView =
  {mode:'list'|'run'|'pins', id, data}`; deep link `#orders/<id>` read at startup (the app already
  reads the hash for auth, line ~209) so the email button lands on the run.
- **List**: "הזמנה חדשה" `.bigbtn` (disabled while a run is running or if shopping list empty or
  unmapped items exist → shows count with a link to the pin screen), then runs as rows: date,
  status pill, per-provider totals, cheapest marked.
- **Run detail**: progress lines per provider while running (poll `GET ?id=` every 4 s while
  `status==='running'`, stop when terminal; reuse the `visibilitychange` refresh), then a
  comparison table, gaps (`.notice`), and for each provider a `.bigbtn` link to `cart_url`
  (target=_blank) — that is the manual approval step. Stale → "המשך" button (`action:'continue'`).
- **Pin screen** (`mode:'pins'`): shopping-list items × enabled providers; per cell either the pinned
  precise product name (tap → unpin/replace) or a search box (seeded with the item name) calling
  `GET /api/products`, results as rows with price/stock, tap = pin. Rendered with `.zone`, `.cat`,
  `li.row` classes; `.banner` for provider errors.
- Persist nothing new in localStorage except `sortBy.orders` is not needed.

## 8. Tests (`test/`, `npm test` = `node --test test/`)

- `weights.test.js`: `toKg` rounding up to the step, zero/undefined weight, defaults table.
- `providers.test.js`: each provider's response → normalised `search` result, using recorded JSON
  fixtures in `test/fixtures/<provider>/*.json` (captured with `scripts/order.js search`);
  registry: enabled only when creds are set, unknown id rejected, shape validated.
- `report.test.js`: email composition from a fake run (cheapest highlighted, gaps listed, kg lines,
  links contain the run id); `mail.test.js` with `fetch` stubbed.
- `run.test.js`: `continueRun` with a fake provider (in-memory login/setCart) against a real DB —
  only when `TEST_POSTGRES_URL` is set (`t.skip` otherwise): happy path, provider failure keeps the
  run going, cancel, stale sweep, one-active index → 409, `needs_weight` and `unpinned` gaps.
  `lib/ordering/run.js` takes `{sql, providers, now}` as injectable deps for this.
- `migrate.test.js` (DB-only): applies migrations to an empty schema twice; second run is a no-op.
- CLAUDE.md: "run `npm test` before committing; new lib modules ship with tests".

## 9. Env vars (README table)

| Variable | Purpose |
| --- | --- |
| `DELIVERY_CITY`, `DELIVERY_STREET`, `DELIVERY_HOUSE` | required; the delivery address every provider resolves its branch/area and fee from |
| `DELIVERY_APARTMENT`, `DELIVERY_FLOOR`, `DELIVERY_ENTRANCE`, `DELIVERY_ZIP` | optional address parts |
| `PROVIDER_TIVTAAM_USER` / `_PASS` | Tiv Taam account; provider enabled when both set |
| `PROVIDER_RAMILEVY_USER` / `_PASS` | v2 (2FA); leave unset in v1 |
| `PROVIDER_<ID>_RUNNER` | optional `external` → that provider's cart is built off-Vercel via `scripts/order.js` |
| existing `RESEND_API_KEY`, `DIGEST_TO`, `DIGEST_FROM`, `APP_URL` | reused for the report |

## Implementation order

0. `CLAUDE.md` with the project facts + conventions (plans in `docs/plans/`, tests), `.gitignore`,
   untrack `node_modules/`, copy this plan to `docs/plans/2026-09-26-automatic-ordering.md`,
   `npm test` wiring with a first test (`weights.test.js`).
1. **Spike (Tiv Taam, in a browser with the user's account, DevTools)**: capture the session
   header name, the login response fields (userId, token, branch, cartId), the cart save/read
   endpoints and payloads, and the cart page URL. Write findings as comments at the top of
   `lib/providers/tivtaam.js`. Needs the credentials in `.env.local` (never committed).
2. Migrations: `db/migrate.js`, `0001_baseline.sql`, `0002_concrete_items.sql`,
   `0003_ordering.sql` (+ weight backfill), `DEFAULTS` rewrite in api/state.js, package.json script, README,
   delete schema.sql. Run against the Supabase project.
3. `lib/mail.js` extraction; api/digest.js uses it.
4. Providers: `http.js`, `index.js`, `tivtaam.js` (search first, then login/cart), `ramilevy.js` (search only).
5. `api/products.js` + pin screen in index.html.
6. `lib/ordering/run.js`, `api/order.js`, `vercel.json` maxDuration, `@vercel/functions`.
7. `lib/ordering/report.js` + email; orders tab list/detail with polling and deep link.
8. README: feature description, env vars, migration workflow, "how to add a provider".

## Verification

- `npm test` passes (unit tests always; DB tests with `TEST_POSTGRES_URL`).
- `npm run migrate` twice: second run applies nothing; `\d order_runs` shows the tables and
  `items.unit_weight_g` is seeded for the produce items.
- After `0002`: `select name from items` has no `פירות`/`תבלינים`/`רטבים`/`קטניות`/`שימורים…`
  rows, the split products exist once each with the old row's numbers, and a household-added item
  is untouched. `reset` in the app seeds the new list. `weights.test.js` covers the defaults table
  (every baseline produce name resolves) and `migrate.test.js` covers the split on a copy of the
  old seed.
- `lib/delivery.js`: missing `DELIVERY_CITY` → start returns 503 with a Hebrew note; with the
  address set, the provider row's `branch` names the branch that serves it, and the fee matches
  the site's checkout for that address.
- Weight path: pin a by-weight tomato product, shopping list wants 3 → run row shows 0.5 kg with
  the per-kg price and the units note; the provider cart holds 0.5 kg. Remove the item's weight →
  `needs_weight` gap.
- `node -e "import('./lib/providers/tivtaam.js').then(p=>p.default.search('חלב 3%',{limit:5}).then(console.log))"`
  returns priced, in-stock products; same for ramilevy.
- With creds in `.env.local` and `vercel dev`: pin 3 items on the pin screen, start a run, watch
  the detail view progress to `done`, open the provider cart link and confirm the online cart
  holds exactly those 3 lines with the same prices/quantities as the page; totals match the
  provider's cart page; the email arrives with working links.
- Gap paths: unpin one item → `unpinned` gap; pin a product the branch marks out of stock →
  `out_of_stock`; wrong password → provider `failed`, run `failed`, email still sent with the error.
- Stale path: set `heartbeat_at` back 10 min on a running run in SQL → list shows "המשך";
  continue completes it.
- Existing flows unchanged: state/digest endpoints, weekly cron email.

## Risks / open points

- SelfPoint cart API details unknown until the spike; if the cart must be tied to a delivery
  area/time slot before fees are computed, `delivery_fee` may be null in v1 and shown as "לפי אזור".
- Weight defaults are rough; the user corrects `unit_weight_g` per item. Rounding up to the
  provider's step may over-buy slightly on small quantities (1 lemon → 0.1 kg).
- Rami Levy behind Cloudflare from Vercel's regions: unverified. The runner is a plain module
  (`continueRun(id)`) so it can be executed from a home machine / GitHub Action later without
  changes to the API or UI.
- One shared `DIGEST_TO`; per-user report recipients are out of scope.
- Each run **replaces** the household's online cart at the provider (so runs are idempotent);
  README says so.
- The concrete-items split (§2b) picks specific products (e.g. קטשופ, מיונז, חרדל for רטבים);
  the household may prefer others and can rename/delete them in the app. Items they added
  themselves that are still category-like stay as they are and show up as unpinned until mapped.
- Address resolution differs per provider (SelfPoint areas vs Rami Levy stores); if an address
  can't be matched automatically, the provider row fails with a clear Hebrew error naming the
  address parts, rather than guessing a branch.
