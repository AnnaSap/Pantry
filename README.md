# בייסליין מלאי — shared household pantry list

Static `index.html` + one Vercel Function, backed by Supabase (Postgres + Auth).

```
index.html      the app (no build step)
api/state.js    the app's endpoint: GET reads state, POST mutates it
api/digest.js   emails a list: on demand from the app, weekly from Vercel Cron
lib/pantry.js   shared by both: the database connection and the category list
vercel.json     the weekly cron schedule
schema.sql      run in Supabase's SQL Editor (safe to re-run; also upgrades)
package.json    two dependencies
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

During a check you count with the − / + buttons. The moment an item's quantity
goes **under its threshold** it is added to the shopping list by itself (the
number turns amber); bring it back up to the threshold and it comes off again.
The shopping list shows how many to buy to get back to the baseline, and
marking an item as bought restocks it to the baseline. Raising a threshold
above what's on hand adds the item to the list too; the baseline can never be
set lower than the threshold.

Tapping an item's name still marks or unmarks it by hand, whatever the
numbers say — for "we have enough, but buy more anyway". A hand mark holds
until the item's quantity or threshold next changes.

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

**4. Create the tables**

Supabase dashboard → SQL Editor → paste `schema.sql` → Run. The tables start
empty; the first `GET /api/state` seeds them from the baseline list in
`api/state.js`.

**Upgrading an existing install:** run the same `schema.sql` again *before*
deploying the new code — each version of the code expects the columns its
`schema.sql` creates, and the app errors until they exist. The script only
adds what's missing:

- *Categories:* adds the `category` column, files the original baseline items
  under their categories (frozen items move to the daily list), merges items
  that have the same name, and adds the no-duplicates index. Items you added
  yourself land under "ללא קטגוריה" until you pick a category in edit mode.
- *Baseline and threshold:* the existing minimum becomes the threshold, the
  baseline starts at twice that, and the quantity on hand starts at the
  baseline — except items currently marked missing, which start one under
  their threshold so they stay on the list. Correct the numbers in the app.

Supabase's dashboard will likely flag these two tables with an "RLS disabled"
warning in its Security Advisor. That's still expected and safe to ignore —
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

**8. Share**

Send people the URL. Each person signs in with their email and password and
stays signed in on that device until they sign out. A forgotten password is
replaced from the sign-in screen, by a link sent to that person's email; the
screen says the same thing whether or not the address has an account, so it
can't be used to find out who's in the household.

## Pinning the dependencies

`package.json` lists versions that may be behind. Before the first deploy:

```bash
npm install postgres@latest @supabase/supabase-js@latest
```

and commit the updated `package.json` and `package-lock.json`.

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
