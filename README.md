# בייסליין מלאי — shared household pantry list

Static `index.html` + one Vercel Function, backed by Supabase (Postgres + Auth).

```
index.html      the app (no build step)
api/state.js    the only endpoint: GET reads state, POST mutates it
schema.sql      run once in Supabase's SQL Editor
package.json    two dependencies
```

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

Supabase's dashboard will likely flag these two tables with an "RLS disabled"
warning in its Security Advisor. That's still expected and safe to ignore —
see "How access control works" below for why.

**5. Turn on Supabase Auth**

- Authentication → Providers → confirm **Email** is enabled (it is by
  default). This is what sends the sign-in links.
- Authentication → URL Configuration → add your Vercel URL (e.g.
  `https://pantry-baseline.vercel.app`) to both **Site URL** and
  **Redirect URLs**. Without this the sign-in link bounces to an error page.
- Settings → API → copy the **Project URL** and the public-facing key
  (labeled *Publishable key* or *anon key* depending on your dashboard) →
  paste both into the two constants at the top of `index.html`'s script →
  commit and push. Both are meant to be public; committing them is fine.

**6. Set the household allowlist**

Vercel → Settings → Environment Variables → add `PANTRY_ALLOWED_EMAILS`: a
comma-separated list of the emails allowed to use the app, e.g.
`anna@example.com,partner@example.com`. If a `PANTRY_KEY` variable exists
from an earlier setup, delete it — nothing reads it anymore.

Redeploy after this (env vars are baked in at deploy time).

**7. Share**

Send people the URL. Each person enters their own email, gets a one-time
sign-in link, and stays signed in on that device until they sign out.

## Pinning the dependencies

`package.json` lists versions that may be behind. Before the first deploy:

```bash
npm install postgres@latest @supabase/supabase-js@latest
```

and commit the updated `package.json` and `package-lock.json`.

## How access control works

Two different parts of Supabase are in play here, and it matters which does what:

**Supabase Auth** issues the magic link and the session token. The browser
talks to it directly through the `supabase-js` script tag in `index.html` —
that's unavoidable, since only Supabase can issue a valid session for its
own project. The two constants at the top of the script (the Project URL
and the public-facing key) exist for this, and both are safe to expose.

**Supabase's data API** (PostgREST, the thing Row Level Security actually
protects) is never used. `api/state.js` still reaches Postgres directly with
the database password, exactly as in the key-based version — which is why
the RLS warning from step 4 is still fine to leave alone.

The real gate is server-side: every request to `/api/state` carries the
visitor's session token, and the function asks Supabase whose token that is,
then checks the resulting email against `PANTRY_ALLOWED_EMAILS`. A valid,
freshly-signed-in session for an email that isn't on the list still gets a
403.

Compared to the old shared key: one person can be removed by editing the
allowlist and redeploying, without touching anyone else's access. There's no
secret to leak — signing in requires control of an actual inbox, not
knowledge of a password. There's no audit trail beyond that, though — adding
"checked by so-and-so" would mean storing the email against each check,
which this version doesn't do.

## Concurrency

Every mutation is a targeted SQL statement against one row, and the response is
the full fresh state. Two people marking two different items at the same time
both land. Two people toggling the *same* item within the same second is the only
racy case, and the loser sees the correct value on the next refresh.

The client refreshes on load and whenever the tab becomes visible again.
