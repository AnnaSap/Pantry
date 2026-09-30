# Pantry Inventory Baseline — shared household pantry list

Static `index.html` + a few Vercel Functions, backed by Supabase (Postgres + Auth).

```
index.html        the app (no build step)
api/state.js      the app's endpoint: GET reads state, POST mutates it
api/digest.js     emails a list: on demand from the app, weekly from Vercel Cron
api/order.js      automatic ordering: starts a run, reports its progress and results
api/products.js   the pin screen: search a supermarket's catalog, pin a product to an item
api/otp.js        where the household phone posts SMS verification codes
lib/core/         the database connection, the sign-in check, email, the delivery address
lib/inventory/    the pantry: categories, items, quantities, "after cooking", unit weights,
                  the default list and the list emails
lib/ordering/     the run, product matching, the report email, the SMS-code relay and
                  the browser runner
lib/providers/    one file per supermarket chain + the registry; platforms/ holds the
                  engines several chains share (SelfPoint, price-transparency files)
lib/names.js      how product names are compared (shared by inventory and ordering)
db/migrations/    the schema, one numbered SQL file per change; db/migrate.js applies them
scripts/order.js  the ordering runner from the command line
test/             `npm test`; mirrors lib/ (test/inventory/items.test.js ↔ lib/inventory/items.js)
docs/plans/       implementation plans (committed with their features)
vercel.json       the weekly cron schedule and the ordering function's time limit
.env.example      every environment variable the app reads, with comments
```

## The lists

| Tab | Checked | Categories |
| --- | --- | --- |
| מקרר ומקפיא | every day | ירקות ופירות · חלבי וביצים · בשרי / דגים · קפואים |
| ארון | Tuesdays | אוכל · טואלטיקה · מוצרים לבית (נייר וחומרי ניקוי) |

Categories are defined once, in `lib/inventory/catalog.js`; the browser receives them with
the state. To rename, reorder or add one, edit that array and redeploy. Each
category belongs to one list, so changing an item's category with the row's pencil (✎) is
also how you move it between the fridge and cupboard lists.

### Baseline, threshold and what's on the shelf

Every item carries three numbers:

| | | |
| --- | --- | --- |
| **בייסליין** (baseline) | how much the house normally holds | set with the row's ✎ |
| **סף** (threshold) | the level it shouldn't drop under | set with the row's ✎ |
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

Threshold and baseline are edited separately, by opening the row with its pencil (✎), and never touch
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
  it (Yochananof has no home delivery, only pick-up, so for it the address picks
  the pick-up branch and the fee is the pick-up fee; Osher Ad has no online
  orders and no delivery at all, so it only picks the branch whose shelf prices
  are compared, shown as "in store"):

  | Variable | Value |
  | --- | --- |
  | `DELIVERY_CITY`, `DELIVERY_STREET`, `DELIVERY_HOUSE` | required |
  | `DELIVERY_APARTMENT`, `DELIVERY_FLOOR`, `DELIVERY_ENTRANCE`, `DELIVERY_ZIP` | optional |

- *Chains* — every chain runs in one of two modes. Without an account it runs
  **as a guest**: a real cart or catalog pricing on the site, so the prices
  (and where the site tells one, the delivery fee) are real, but it is not
  your cart there — to order you sign in on the site and add the products.
  With an account the run **signs in and replaces the household's own cart**
  with the list, so approving the order is one click on the site. Every chain
  has the same variables (`.env.example` lists them all):

  | Variable | Value |
  | --- | --- |
  | `PROVIDER_<ID>_USER`, `PROVIDER_<ID>_PASS` | the household's account on that chain → account mode |
  | `PROVIDER_<ID>_ENABLED=false` | switch the chain off entirely, whatever else is set (also `0` / `no` / `off`); its credentials can stay |
  | `PROVIDER_<ID>_GUEST=0` | turn the chain's no-account mode off (the chain is then off until an account is set) |
  | `PROVIDER_<ID>_RUNNER=browser` (the default when unset) | the chain is built **through a Chrome on your computer that you signed in to** (see *Ordering from a browser at home* below); no `USER`/`PASS` needed, it runs in account mode. Osher Ad has no online shop and always runs on Vercel |
  | `PROVIDER_<ID>_RUNNER=vercel` | the chain is built on Vercel: with `USER`/`PASS` in account mode, otherwise as a guest |
  | `PROVIDER_<ID>_RUNNER=external` | Vercel skips this chain's cart and `npm run order -- run <id>` builds it from another machine (for sites that block foreign servers) |

  `<ID>` is the chain id in upper case. What each chain does in each mode:

  | Chain | `<ID>` | Account | Guest |
  | --- | --- | --- | --- |
  | [Tiv Taam](https://www.tivtaam.co.il) | `TIVTAAM` | site username + password; your open cart is replaced | anonymous cart at the branch serving your address, with its delivery fee |
  | [Rami Levy](https://www.rami-levy.co.il) | `RAMILEVY` | no password on the site: `USER` = the account's **email**, the site texts a code to `HOUSEHOLD_PHONE`, the phone relays it (`OTP_SECRET`). The site also asks for a reCAPTCHA on that call, which the app never fakes — if it insists, `PROVIDER_RAMILEVY_TOKEN` (the `EcomToken` request header copied from your own signed-in browser session, DevTools → Network) gets in without a sign-in | the site prices the list anonymously, delivery line included, at the store that delivers to your address |
  | [Shufersal](https://www.shufersal.co.il/online) | `SHUFERSAL` | site email + password (the storefront's own form); your cart is emptied and refilled | anonymous cart on the storefront, priced with the delivery fee of the default area |
  | [Yochananof](https://yochananof.co.il) | `YOCHANANOF` | site email + password, **or** `HOUSEHOLD_PHONE` + `OTP_SECRET` (the site's SMS sign-in); your cart is emptied and refilled. The site is pick-up only: the "delivery fee" is the pick-up fee at the branch in your city, or at `PROVIDER_YOCHANANOF_BRANCH` (a store code like `s79` or the branch's name; only the site's pick-up branches count) | anonymous cart at that branch, same fee |
  | [Hatzi Hinam](https://shop.hazi-hinam.co.il) | `HAZIHINAM` | site email/ID + password; your cart is emptied and refilled, fee and minimum order from the site | anonymous cart with the site's fee and minimum order |
  | [Keshet Teamim](https://www.keshet-teamim.co.il) | `KESHETTEAMIM` | site username + password (a SelfPoint shop like Tiv Taam). Its shop blocks servers, so set `RUNNER=external` and build it from home | the **official price-transparency files** (`url.publishedprices.co.il`): shelf prices at the nearest store, no fee, no cart |
  | [Victory](https://www.victoryonline.co.il) | `VICTORY` | site username + password (a SelfPoint shop). Its shop blocks servers and even plain scripts from home, so use `RUNNER=browser` (your signed-in Chrome) | the price-transparency files from `laibcatalog.co.il`: shelf prices at a store in your city, no fee, no cart |
  | [Osher Ad](https://osherad.co.il) | `OSHERAD` | — (no online shop and no delivery: you shop at the branch; `USER`/`PASS` are ignored) | the price-transparency files, as above; the app and the email show it as in-store, with no fee |

  A chain whose sign-in cannot be finished by the server (the SMS code never
  arrived, the site insisted on its captcha, a hand-over token expired) still
  prices the list as a guest, and the run says why it is not your cart.
  Account sign-ins were built from each site's own JavaScript and probed
  without an account; the first run with real credentials is the real test
  (`npm run order -- login <id>` shows what the site answered).

  **No account is needed for the comparison.** Every chain runs in its
  no-account mode by default, so the הזמנות tab works in production the
  moment the delivery address is set. Some chains answer a server abroad
  with a bot-protection page (a "Just a moment…" challenge); the run shows
  that as "האתר חוסם גישה משרתים" for that chain and continues with the
  others, and **בדיקת חיבור לסופרים מהשרת** on the tab checks every chain
  from where the app is hosted. Such a chain can be run from a home machine
  with `PROVIDER_<ID>_RUNNER=external`. The app does not try to disguise
  itself as a browser to get past those pages, and it does not fill in
  captchas.

- *Ordering from a browser at home* — the most reliable way to get the
  household's **own** carts filled: no captcha, SMS relay or blocked server
  in the way, because you sign in yourself, once, in a real Chrome.
  1. `npm install` on the home computer (it brings `playwright-core`; Google
     Chrome must be installed — or `npx playwright-core install chromium` and
     `PANTRY_BROWSER_CHANNEL=chromium`), `vercel env pull .env.local`.
  2. Nothing to set: `PROVIDER_<ID>_RUNNER` defaults to `browser`, so the app
     leaves every chain (but Osher Ad) to you. Set `RUNNER=vercel` for a chain
     the server should build instead.
  3. `npm run order -- browser` opens Chrome with a tab per chain (all at
     once) and says where you are signed in — a chain you are already signed
     in to answers within a few seconds; a chain that fails or isn't signed in
     prints its site's address to open by hand. Sign in in each tab (captchas
     and SMS codes are yours to type), then press Enter. Each tab closes by
     itself once its chain is checked, and Chrome when all are. If a site
     shows a "not a robot" check, tick it in the tab when asked. Some shops
     (Victory and Keshet Teamim, on the SelfPoint platform) block the
     automated Chrome outright even though your own browser gets in. By
     default the app doesn't disguise its Chrome, and an order prices those
     chains from their published price files instead. To get into them
     anyway, add `--hide-automation` (`npm run order -- browser
     --hide-automation`, also for `start` / `run`): Chrome then doesn't say it
     is automated. Off by default, and it may go against the shop's terms of
     use. A profile the site already blocked stays blocked until you delete
     that site's data in the app's Chrome (🔒 in the address bar → *Cookies
     and site data* → delete). The profile (`~/.pantry/browser`,
     `PANTRY_BROWSER_PROFILE`) keeps you signed in for the next runs — it
     holds live sessions, so keep it private.
  4. To order: `npm run order -- start` builds every chain's cart (the browser
     ones in Chrome, the rest as usual) and emails the report. A run started
     from the app shows those chains as "ממתין להרצה מהמחשב בבית" until
     `npm run order -- run <id>` picks it up. A chain you are signed out of
     waits for you to sign in in its tab (Enter) or is skipped (`s`).

  The run calls each site's own API from inside its tab, so it goes out as
  your signed-in browser from your connection. It is an ordinary visible
  Chrome: nothing hides the automation and nothing solves captchas. A site
  that refuses it anyway is reported as blocked (Keshet Teamim's Cloudflare
  did, on 2026-09-26, after a few automated visits); open it in the tab, and
  if it loads there, run again.

- *SMS codes* — Rami Levy (and Yochananof, if you prefer its phone sign-in)
  text a one-time code to the account's phone. The phone forwards it:

  | Variable | Value |
  | --- | --- |
  | `OTP_SECRET` | any random string, 16+ characters; the phone sends it as `Authorization: Bearer …` |
  | `HOUSEHOLD_PHONE` | the one number the accounts are registered with, where the codes are sent |

  On the phone, an automation app (MacroDroid, Tasker, iOS Shortcuts) with a
  trigger "SMS received" and an action "HTTP POST" to
  `https://YOUR-APP.vercel.app/api/otp`, header `Authorization: Bearer <OTP_SECRET>`,
  JSON body `{"text": "<the message text>", "sender": "<the sender>"}`. The
  server pulls the code out of the text, keeps it for ten minutes, and the
  run that asked for it takes the first unused one that arrives after it
  asked (the run waits up to two minutes, showing "ממתין לקוד מה-SMS…").
  Codes are never logged. To test the relay by hand:

  ```bash
  curl -X POST -H "Authorization: Bearer $OTP_SECRET" -H 'content-type: application/json' \
    -d '{"text":"קוד האימות שלך הוא 123456"}' https://YOUR-APP.vercel.app/api/otp
  ```

  From a terminal, `npm run order -- login ramilevy` asks for the code on the
  keyboard instead.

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
  (`lib/inventory/weights.js`) or the chain's own figure; the row's ✎ editor has it too. The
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
  npm run order -- login tivtaam        # try the account (an SMS-code chain asks for the code here)
  npm run order -- start                # a full run from this machine
  ```

- *Adding a chain:* one file in `lib/providers/` exporting `{id, name, site,
  cartUrl, resolveDelivery, search, login, setCart}` (the shape is documented
  in `platforms/selfpoint.js`; `login(creds, delivery, {otp})` gets `otp.wait()` for an
  SMS code), one entry in `lib/providers/index.js`, fixtures in `test/fixtures/`, tests
  in `test/providers/`, and its row in the table above.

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
