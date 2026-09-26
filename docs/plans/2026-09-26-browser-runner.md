# Browser runner — build the household's carts from a real browser at home

## Why

Every chain with an account stops somewhere on the server path: Rami Levy insists on a
reCAPTCHA at sign-in (422), Tiv Taam and Hatzi Hinam attach one too, Keshet Teamim's shop
answers servers with a Cloudflare challenge, and SMS sign-ins need the phone relay. The result is
guest carts: real prices, but the household rebuilds the cart by hand.

A browser the household signs in to once solves all of it without bypassing anything: a person
signs in (captcha, SMS code and all), the browser profile keeps the session, and the runner builds
the cart **through that browser**, as the signed-in user, from the home IP.

## Decisions

- **One-shot CLI**, no daemon: `npm run order -- start` / `run <id>` build browser chains on the
  machine they run on. `npm run order -- browser` opens the browser to sign in and shows who is
  signed in where.
- **Every account chain** can go through it: `PROVIDER_<ID>_RUNNER=browser`. Such a provider is
  in account mode with no credentials in env: the browser profile is the credential. (Osher Ad has
  no shop, `account: false`, so it stays on the price files.)
- **The site's own API, from inside the page.** No clicking through UIs: every provider method
  already takes a `fetchFn`; the browser runner hands them one that runs `fetch()` in a tab on the
  chain's site (`credentials: 'include'`). The request carries the browser's cookies, Cloudflare
  clearance and the household's IP; all provider logic, matching and reporting stay as they are.
- **The session comes from what the page already holds.** Each provider declares a `browser`
  block: the page to open and which request header carries its token (`authorization` /
  `ecomtoken`); the runner watches the site's own requests for it, then confirms the account with
  one call (`signedIn`). Shufersal is cookie-only: its check is `/my-account`.
- **Not signed in** → the CLI says so and waits for Enter while the household signs in in the open
  window; the non-interactive path marks the chain `skipped` with a note.
- **Stance unchanged**: an ordinary visible Chrome (installed Chrome via `channel: 'chrome'`,
  bundled Chromium as fallback), no stealth plugins, `navigator.webdriver` left alone, no captcha
  solving. A person does any challenge. If a site still refuses, it is reported as `blocked`.
- `playwright-core` is a devDependency and only `scripts/` imports `lib/browser.js`, so nothing
  reaches the Vercel bundle.
- Profile: `~/.pantry/browser` (`PANTRY_BROWSER_PROFILE`), one profile for every chain. It holds
  live sessions → git-ignored location outside the repo, never logged.

## Pieces

```
lib/browser.js          pageFetch (fetch inside a page), withFetch (bind a fetchFn to a
                        provider), sniffToken, openBrowser / browserFor (Playwright, lazy import)
lib/providers/*.js      `browser: { home, token: {host, header}, signedIn(session, fetchFn) }`
lib/providers/index.js  runner 'browser'; modeFor → 'account' for a browser chain
lib/ordering/run.js     createRunner({ browser }): for runner 'browser', resolveDelivery / search /
                        setCart get the page's fetchFn and the session comes from browser.session(p)
scripts/order.js        `browser` command; start/run also run browser rows
```

## Verification

- Unit: `pageFetch` header handling and response shape, `withFetch`, token sniffing, registry.
- Runner (DB): a browser row is left for the browser runner, built with the injected browser.
- By hand, per chain: `npm run order -- browser`, sign in, then `npm run order -- start`; the cart
  on the site holds the list.

## Findings while building (2026-09-26, signed out, real Chrome on this machine)

- Through `pageFetch`, signed out: Tiv Taam, Rami Levy, Shufersal, Yochananof and Hatzi Hinam all
  resolve delivery and search, and a Tiv Taam guest cart was created and priced from the page.
  Every `browser.session` answered "not signed in", as it should.
- `credentials: 'include'` makes api.yochananof.co.il refuse the call (CORS); the default works.
- Rami Levy sends an `Authorization: Bearer` JWT **even for guests**, so sniffing headers can't tell
  guest from account. The page keeps `localStorage.ramilevy.authuser = {user, guestToken}` and the
  session is read from `user.token`.
- Hatzi Hinam in the browser is a cookie session (`H_Authentication`): `general/init` answers
  `AnonymousToken: null` there, and calls work with no bearer. The provider handles both.
- Keshet Teamim's shop loaded in the first automated visit, then Cloudflare answered "Attention
  Required!" for the whole site. Added to the block detector; the run reports it and does not try
  to get around it. With a person's normal use of the profile it may pass. To be seen.
- Still to confirm with real accounts: which request header carries the SelfPoint and
  Yochananof tokens once signed in (expected `authorization`), and that Rami Levy's `user.token`
  is accepted as `EcomToken`.
- Errors: `npm run order -- browser` crashed on the first failing chain with a stack trace
  (Keshet Teamim blocked while resolving the branch; Tiv Taam's `page.goto` waiting for `load`
  timed out after 60 s). Now each chain's error becomes one line from `explainBrowserError`
  (what failed, at which step, what to try) and the other chains still run; runs store the same
  line. Navigation waits for `domcontentloaded` and gives `load` only 15 s.
