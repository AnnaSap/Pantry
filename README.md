# בייסליין מלאי — shared household pantry list

Static `index.html` + a few Vercel Functions, backed by Supabase (Postgres + Auth).

```
index.html        the app (no build step)
api/state.js      the app's endpoint: GET reads state, POST mutates it
api/digest.js     emails a list: on demand from the app, weekly from Vercel Cron
api/order.js      automatic ordering: starts a run, reports its progress and results
api/products.js   the pin screen: search a supermarket's catalog, pin a product to an item
lib/pantry.js     shared: the database connection, auth check and the category list
lib/providers/    one file per supermarket chain (tivtaam, ramilevy) + the registry
lib/ordering/     the run itself and the report email
lib/weights.js    units → kg for produce, with default unit weights
db/migrations/    the schema, one numbered SQL file per change; db/migrate.js applies them
scripts/order.js  the ordering runner from the command line
test/             `npm test`
docs/plans/       implementation plans (committed with their features)
vercel.json       the weekly cron schedule and the ordering function's time limit
```

## The lists

| Tab | Checked | Categories |
| --- | --- | --- |
| מקרר ומקפיא | every day | ירקות ופירות · חלבי וביצים · בשרי / דגים · קפואים |
| ארון | Tuesdays | אוכל · טואלטיקה · מוצרים לבית (נייר וחומרי ניקוי) |

Categories are defined once, in `lib/pantry.js`; the browser receives them with
the state. To rename, reorder or add one, edit that array and redeploy. Each
category belongs to one list, so changing an item's category in edit mode is
also how you move it between the fridge and cupboard lists.

### Baseline, threshold and what's on the shelf

Every item carries three numbers:

| | | |
| --- | --- | --- |
| **בייסליין** (baseline) | how much the house normally holds | set in edit mode |
| **סף** (threshold) | the level it shouldn't drop under | set in edit mode |
| quantity on hand | what's there right now | the − / + next to each item |

During a check you count with the − / + buttons. The shopping list is not a
list anyone keeps: it is simply every item whose quantity is **under its
threshold**, recomputed on every count. Go under the threshold and the item
is on the list (the number turns amber) asking for baseline − quantity;
find another one in the back of the cupboard and the amount asked for drops,
or the item leaves the list once it's back at the threshold. Nothing is
marked by hand — if you want more of something, count what's really there.

Buying adds what came home: tap an item on the shopping list, say how many
you bought (prefilled with the amount asked for), and its quantity grows by
that. A partial buy keeps it on the list for the rest; a full one takes it
off. **סיימתי את הקנייה** does the same for the whole list at once — every
item with its prefilled amount, editable before the one confirmation.

After cooking, use the search box at the top of either check list. Typing
filters both lists at once (so you needn't know whether onions live in the
fridge tab or the cupboard tab) and each row keeps its − / +. Typing a line
like `2 עגבניות, בצל, ביצים 3` and pressing Enter takes those amounts off in
one go — a name without a number means one — and shows what came off, with
a "ביטול" that puts it back. Names are matched forgivingly: the exact item,
else the one starting with what you typed, else the one containing it.

Threshold and baseline are edited separately, in edit mode, and never touch
the quantity; they're there to be recalibrated as you learn the household's
pace. The baseline can't go under the threshold: an edit that would do that
is refused with a message saying which one to move first.

Every list (both checks and the shopping list) has a sort picker — list order,
א–ב, or missing-first — applied inside each category and remembered per device.

An item name can exist only once across both lists, ignoring case and extra
spaces. Adding a name that's already there shows a message saying where it
lives instead of adding it; a unique index in the database backs that up.

## Setup

**1. Push to GitHub**

```bash
cd pantry
git init && git add -A && git commit -m "pantry baseline"
gh repo create pantry-baseline --private --source=. --push
```

**2. Import into Vercel**

Vercel dashboard → Add New → Project → import the repo. Framework preset: **Other**.
No build command, no output directory.

**3. Provision Supabase**

Project → Storage → Browse Marketplace → **Supabase** → create a project in the
region closest to your functions. The integration auto-syncs several env vars,
including `POSTGRES_URL` — that's the Supavisor transaction-mode pooler string
`api/state.js` reads, and you don't need to copy it in by hand. It also syncs
`SUPABASE_URL` and `SUPABASE_ANON_KEY`, which the function uses to verify
sign-ins (see below).

**4. Create the tables (migrations)**

The schema lives in `db/migrations/`, one numbered SQL file per change, applied
in order and recorded in a `schema_migrations` table so each runs once:

```bash
npm install
vercel env pull .env.local      # brings POSTGRES_URL (and the rest) from the Vercel project
npm run migrate                 # applies whatever hasn't been applied yet
```

Run it again *before* deploying every new version — each version of the code
expects the columns its migrations create. Without the Vercel CLI, paste the
files into Supabase's SQL Editor instead, in order: every file is idempotent
and ends by recording itself, so the runner and the editor can be mixed.
The tables start empty; the first `GET /api/state` seeds them from the
baseline list in `api/state.js`.

What the migrations do to an existing install:

- *0001 (baseline):* the schema as it was before migrations were tracked —
  categories, baseline/threshold/quantity, the no-duplicates index. Already
  applied installs are untouched.
- *0002 (items are products):* baseline entries that named a category or a
  pair ("פירות", "תבלינים", "קוסקוס / בורגול") become concrete products with
  the same numbers, so each can be pinned to one supermarket product. Items
  you added yourself are left alone; names that already exist are skipped.
- *0005 (derived missing):* the stored missing flag goes — an item is on the
  list exactly when its quantity is under its threshold. An item that was
  marked by hand while its count said otherwise is set one under its
  threshold so it stays on the list. The baseline-above-threshold rule and
  non-negative counts become database constraints.
- *0003 (ordering):* the ordering tables, plus a per-item unit weight for
  produce, filled in from a table of average weights.

Supabase's dashboard will likely flag the tables with an "RLS disabled"
warning in its Security Advisor. That's expected and safe to ignore —
see "How access control works" below for why.

**5. Turn on Supabase Auth**

- Authentication → Providers → confirm **Email** is enabled (it is by
  default). People sign in with email and password; Supabase's emails are
  only used for the choose-a-password link.
- Authentication → URL Configuration → add your Vercel URL (e.g.
  `https://pantry-baseline.vercel.app`) to both **Site URL** and
  **Redirect URLs**. Without this the choose-a-password link bounces to an
  error page.
- Settings → API → copy the **Project URL** and the public-facing key
  (labeled *Publishable key* or *anon key* depending on your dashboard) →
  paste both into the two constants at the top of `index.html`'s script →
  commit and push. Both are meant to be public; committing them is fine.

**6. Close sign-ups and add the household**

This step is the access control — don't skip it. The function lets in anyone
who has an account in the Supabase project, so accounts must only exist for
household members.

- Authentication → Sign In / Providers → turn **off** "Allow new users to
  sign up". With it on, anyone who finds the URL can create an account with
  their own email and read, edit or reset the list.
- Authentication → Users → **Add user** → *Create new user* for each
  household member: their email, a password, and "Auto Confirm User" on.
  Tell them the password, or skip that and let them choose their own with
  "שכחתי סיסמה / עוד אין לי סיסמה" on the sign-in screen — it emails a link
  that opens the app on a choose-a-password form. That same link is how
  anyone who was added earlier, back when sign-in was by emailed link, gets
  a password: their account exists but has none yet.
- If the Users list already contains anyone who shouldn't be there, delete
  them.

If `PANTRY_KEY` or `PANTRY_ALLOWED_EMAILS` variables exist in Vercel from an
earlier setup, delete them — nothing reads them anymore.

**7. Email**

Every list in the app has a **שליחת הרשימה למייל** button that emails that
list — grouped by category, with quantities and current shortages — whenever someone
asks for it. Nothing is sent daily. The one automatic email is the cupboard
list, once a week on Tuesday, before Wednesday's shopping. Both go through
`api/digest.js` to the same address, via [Resend](https://resend.com) (free
tier is plenty). Until the variables below are set, the button just reports
that email isn't configured.

- Create a Resend account **with the email address that should receive the
  lists**, then API Keys → create one. Until you verify a domain of your own
  in Resend, it only delivers to the account's own address — which is exactly
  this use case. To send to other household members too, verify a domain and
  set `DIGEST_FROM`.
- Vercel → Settings → Environment Variables:

  | Variable | Value |
  | --- | --- |
  | `RESEND_API_KEY` | the key from Resend |
  | `DIGEST_TO` | recipient address (comma-separated for several) |
  | `CRON_SECRET` | any random string, 16+ characters — Vercel sends it with the weekly cron call and the function rejects cron calls without it. (The in-app button doesn't use it; it's authorized by the visitor's sign-in, like everything else.) |
  | `DIGEST_FROM` | optional; defaults to `Pantry <onboarding@resend.dev>` |
  | `APP_URL` | optional; the link in the email. Defaults to the production URL |

- Redeploy. The schedule in `vercel.json` then shows up under Settings → Cron
  Jobs. It's in **UTC**: `0 18 * * 2` is Tuesday 21:00 Israel time in summer,
  20:00 in winter. On the Hobby plan Vercel fires anywhere within that hour.
  To turn the weekly email off too, delete the entry from `vercel.json`.

The quickest test is the button in the app. To trigger the cron path by hand:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://YOUR-APP.vercel.app/api/digest?level=weekly&force=1"
```

`level` is `daily`, `weekly` or `cart`; `force=1` skips the once-per-day guard (the
`digest_log` table, which keeps a repeated cron delivery from emailing twice).

**8. Automatic ordering (optional)**

The **הזמנות** tab builds the shopping list as an online cart at every
connected supermarket, records what each cart holds and costs, emails a
comparison, and links to each cart so someone in the household approves the
order on the supermarket's site. Nothing is ordered by the app itself.

- *Delivery address* — every chain works out its branch and delivery fee from
  it:

  | Variable | Value |
  | --- | --- |
  | `DELIVERY_CITY`, `DELIVERY_STREET`, `DELIVERY_HOUSE` | required |
  | `DELIVERY_APARTMENT`, `DELIVERY_FLOOR`, `DELIVERY_ENTRANCE`, `DELIVERY_ZIP` | optional |

- *Chains* — a chain is on when its account is set:

  | Variable | Value |
  | --- | --- |
  | `PROVIDER_TIVTAAM_USER`, `PROVIDER_TIVTAAM_PASS` | the household's [Tiv Taam](https://www.tivtaam.co.il) account. Without them Tiv Taam still runs **as a guest**: the cart is built anonymously and the prices, delivery fee and totals are real, but it isn't your cart on the site — to order, sign in there and add the products (set `PROVIDER_TIVTAAM_GUEST=0` to turn guest mode off) |
  | `PROVIDER_RAMILEVY_USER`, `PROVIDER_RAMILEVY_PASS` | Rami Levy — next version (its sign-in needs an SMS code); leave unset. Without them the list is **priced from the catalog** at a store in your city: real prices, no delivery fee |
  | `PROVIDER_SHUFERSAL_*`, `PROVIDER_YOCHANANOF_*`, `PROVIDER_HAZIHINAM_*` | Shufersal, Yochananof and Hatzi Hinam — account sign-in is the next version; each already works without one. Shufersal is priced from its catalog; Yochananof builds a guest cart at the branch in your city; Hatzi Hinam builds a guest cart and reports its delivery fee and minimum order |
  | `PROVIDER_KESHETTEAMIM_*`, `PROVIDER_OSHERAD_*` | Keshet Teamim and Osher Ad have no usable online API for a server (Keshet Teamim's shop blocks servers, Osher Ad has no shop), so they are priced from the **official price-transparency files** every chain must publish (`url.publishedprices.co.il`, public per-chain user, no password): shelf prices at the store nearest your city, no delivery fee, no cart |
  | `PROVIDER_<ID>_GUEST=0` | turn a chain's no-account mode off |

  **No account is needed for the comparison.** Every chain runs in its
  no-account mode by default, so the הזמנות tab works in production the
  moment the delivery address is set. Some chains answer a server abroad
  with a bot-protection page (a "Just a moment…" challenge); the run shows
  that as "האתר חוסם גישה משרתים" for that chain and continues with the
  others, and **בדיקת חיבור לסופרים מהשרת** on the tab checks every chain
  from where the app is hosted. Such a chain can be run from a home machine
  with `PROVIDER_<ID>_RUNNER=external`. The app does not try to disguise
  itself as a browser to get past those pages.
  | `PROVIDER_<ID>_RUNNER` | optional, `external`: Vercel skips this chain's cart and `npm run order -- run <id>` builds it from another machine (for sites that block foreign servers) |

  The report goes to `DIGEST_TO` through Resend, like the list emails.

- *Which product?* Supermarkets sell "חלב 3% 1 ליטר תנובה", not "חלב". An
  item you haven't matched by hand gets, at every chain, **the cheapest
  product that fits its name**: every word of the item's name must appear in
  the product's name as a whole word ("חלב 3%" → the cheapest product with
  both "חלב" and "3%"), a product whose name *is* or *starts with* the item's
  name beats one that merely contains it ("לחם 500גר" over "פרורי לחם"), the
  chain's own department is used as a tie-breaker when it agrees with the
  pantry category (fresh cucumbers over pickles for a produce item), and only
  then price decides. So name items precisely — "חלב 3%" not "חלב" — or pin
  the exact product once on the **בחירת מוצרים בסופרים** screen (search the
  chain, tap the product; the same screen has a one-tap "cheapest for
  everything" button). A hand pin always wins; an automatic one is refreshed
  every run and marked "(אוטומטי)". `ORDER_AUTO_PICK=0` disables the
  automatic choice.
  Products sold by weight need to know how much one pantry unit weighs — the
  app asks when you pin one, prefilled from a table of average weights
  (`lib/weights.js`) or the chain's own figure; edit mode has it too. The
  pantry keeps counting units; the cart shows kilograms.

- *What goes in.* A run is triggered by the shopping list (items under their
  threshold), but since an order is being made anyway, every item that is
  under its **baseline** joins it too, topped up to the baseline and marked
  "השלמה לבייסליין". Nothing under the threshold means no order, however
  many items sit a little under their baseline.
- *A run* snapshots that list, and per chain: signs in, replaces the
  account's open cart with the list, reads back prices, delivery fee and
  total, and stores every line (or why it's missing: no pin, no weight, out of
  stock, product gone). One run at a time; the tab polls while it goes. On the
  Hobby plan a function may run 5 minutes — a run cut off mid-way shows as
  "נעצרה" with a **המשך** button, and continuing is safe because the cart is
  rebuilt from scratch. Note that a run **replaces whatever was in the
  household's cart on that site**.

- *From the command line* (reads `.env.local`):

  ```bash
  npm run order -- providers            # what's configured
  npm run order -- search tivtaam "חלב 3%"
  npm run order -- delivery tivtaam     # which branch serves the address
  npm run order -- login tivtaam        # try the account
  npm run order -- start                # a full run from this machine
  ```

- *Adding a chain:* one file in `lib/providers/` exporting `{id, name, site,
  cartUrl, resolveDelivery, search, login, setCart}` (the shape is documented
  in `tivtaam.js`), one entry in `lib/providers/index.js`, fixtures and tests
  in `test/`, and its env vars above.

**9. Share**

Send people the URL. Each person signs in with their email and password and
stays signed in on that device until they sign out. A forgotten password is
replaced from the sign-in screen, by a link sent to that person's email; the
screen says the same thing whether or not the address has an account, so it
can't be used to find out who's in the household.

## Pinning the dependencies

`package.json` lists versions that may be behind. Before the first deploy:

```bash
npm install postgres@latest @supabase/supabase-js@latest @vercel/functions@latest
```

and commit the updated `package.json` and `package-lock.json`.

## Tests and plans

`npm test` runs the suite (`node --test`). Tests that need a database run only
when `TEST_POSTGRES_URL` points at a throwaway Postgres (each test drops and
recreates its public schema) and are skipped otherwise:

```bash
docker run -d --rm --name pantry-test-pg -p 55432:5432 \
  -e POSTGRES_PASSWORD=test -e POSTGRES_DB=pantry_test postgres:16-alpine
TEST_POSTGRES_URL=postgres://postgres:test@localhost:55432/pantry_test npm test
```

Implementation plans live in `docs/plans/` and are committed with their
features; `CLAUDE.md` holds the project facts and conventions.

## How access control works

Two different parts of Supabase are in play here, and it matters which does what:

**Supabase Auth** checks the password and issues the session token. The browser
talks to it directly through the `supabase-js` script tag in `index.html` —
that's unavoidable, since only Supabase can issue a valid session for its
own project. The two constants at the top of the script (the Project URL
and the public-facing key) exist for this, and both are safe to expose.

**Supabase's data API** (PostgREST, the thing Row Level Security actually
protects) is never used. `api/state.js` still reaches Postgres directly with
the database password, exactly as in the key-based version — which is why
the RLS warning from step 4 is still fine to leave alone.

The gate is server-side: every request to `/api/state` carries the visitor's
session token, and the function asks Supabase whose token that is. Any valid
session is let in — there is no second list of emails in the function. That
makes the Supabase user list the household list, which is only true while
sign-ups are disabled (step 6). The app having no sign-up form isn't a
control, since anyone can call Supabase Auth directly with the public key.

Compared to the old shared key: one person can be removed by deleting their
user in the Supabase dashboard, without touching anyone else's access and
without a redeploy (their current access token keeps working until it expires,
an hour by default). Each person has their own password rather than one
shared secret, and a leaked one is replaced by its owner from the sign-in
screen. Supabase's defaults allow 6-character passwords; Authentication →
Sign In / Providers → Email lets you raise that (the app's own form asks for
8). There's no audit trail beyond that, though — adding
"checked by so-and-so" would mean storing the email against each check,
which this version doesn't do.

## Concurrency

Every mutation is a targeted SQL statement against one row, and the response is
the full fresh state. Two people marking two different items at the same time
both land. Two people toggling the *same* item within the same second is the only
racy case, and the loser sees the correct value on the next refresh.

The client refreshes on load and whenever the tab becomes visible again.
