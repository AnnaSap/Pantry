# בייסליין מלאי — shared household pantry list

Static `index.html` + one Vercel Function, backed by Supabase Postgres.

```
index.html      the app (no build step)
api/state.js    the only endpoint: GET reads state, POST mutates it
schema.sql      run once in Neon
package.json    one dependency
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
`api/state.js` reads, and you don't need to copy it in by hand.

**4. Create the tables**

Supabase dashboard → SQL Editor → paste `schema.sql` → Run. The tables start
empty; the first `GET /api/state` seeds them from the baseline list in
`api/state.js`.

Supabase's dashboard will likely flag these two tables with an "RLS disabled"
warning in its Security Advisor. That's expected here and safe to ignore:
Row Level Security governs access through Supabase's PostgREST API using the
`anon`/`authenticated` keys, and this app never uses that API or those keys —
`api/state.js` connects straight over Postgres with the database password,
which RLS doesn't gate. The `x-pantry-key` check in the function is the only
access control in this setup, same as the Neon version.

**5. Set the household key**

Vercel → Settings → Environment Variables → add `PANTRY_KEY`, applied to all
environments. Generate one with:

```bash
openssl rand -base64 18
```

Redeploy after adding it (env vars are baked in at deploy time).

**6. Share**

Send the URL and the key separately. Each person enters the key once; it is kept
in `localStorage` on their device and sent as `x-pantry-key` on every request.

## Pinning the dependency

`package.json` lists a version that may be behind. Before the first deploy:

```bash
npm install postgres@latest
```

and commit the updated `package.json` and `package-lock.json`.

## What the key does and does not do

It is a shared bearer secret over TLS, compared in constant time on the server.
It stops a stranger who finds the URL from reading or editing the list.

It does not give you per-person identity, revocation for one device without
rotating for everyone, an audit trail of who marked what, or any rate limiting.
To rotate: change `PANTRY_KEY`, redeploy, tell everyone the new one.

## Concurrency

Every mutation is a targeted SQL statement against one row, and the response is
the full fresh state. Two people marking two different items at the same time
both land. Two people toggling the *same* item within the same second is the only
racy case, and the loser sees the correct value on the next refresh.

The client refreshes on load and whenever the tab becomes visible again.
