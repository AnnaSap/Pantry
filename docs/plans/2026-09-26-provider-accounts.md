# Account mode for every chain, and `.env.example`

> Status: implemented on branch `provider-accounts` (2026-09-26). Every sign-in flow below
> was read from the chain's public JavaScript and probed with curl without an account, the
> way Tiv Taam's was; none has yet been exercised with a real account. The first run with
> credentials is the verification (`npm run order -- login <id>` prints the session shape),
> and field names may need adjusting then — each provider file says what was verified.

## Context

The ordering runs (see `2026-09-26-automatic-ordering.md`) work for every chain in a
**no-account mode**: an anonymous cart or catalog pricing, real prices, but not the household's
own cart on the site. Tiv Taam was the one chain with an **account mode** (credentials →
sign in → replace the account's open cart). This plan brings every other chain to the same
place, as far as each site allows, and adds `.env.example` listing every variable the app reads.

## What "account mode" means per chain

| Chain | Sign-in | Account cart | Delivery fee | Notes |
| --- | --- | --- | --- | --- |
| Tiv Taam | username + password (SelfPoint `POST /sessions`) | the account's open cart, replaced | from the area lookup | unchanged |
| Rami Levy | **email → SMS code** (`USER` = email, `HOUSEHOLD_PHONE` = where the code goes, relayed by the phone) — the site also requires a reCAPTCHA on that call (verified 422), which the app never fakes; `PROVIDER_RAMILEVY_TOKEN` (EcomToken from the browser) is the hand-over | `POST /api/v2/cart` with `EcomToken` (replaces the whole cart) | the `is_delivery` line in the cart answer | guest mode now prices a real cart with the fee too; Cloudflare may want `RUNNER=external` |
| Shufersal | email + password (Hybris `j_spring_security_check`, CSRF + cookies) | `cart/remove` then `cart/add` per line, HTML fragments parsed | total − lines (the total includes it) | anonymous carts work too (v1's 405 was the missing CSRF token) → guest mode is a real cart now |
| Yochananof | email + password (`generateCustomerToken`) **or** phone + SMS code (`sendLoginOtpV2` / `generateCustomerTokenOtp`) | `customerCart` → remove every line, add the list | pick-up fee via `setShippingMethodsOnCart(instore/pickup)`; pick-up only | same GraphQL as the guest path; cart read back after adding |
| Hatzi Hinam | email/ID + password (`proxy/Login`, bearer token; the browser attaches a reCAPTCHA token, sent empty here) | `DELETE item/removeItemsInCart`, then the same calls with the account's bearer | `order/cartSummary`, as today | `user/info` confirms the account |
| Keshet Teamim | username + password (SelfPoint retailer 1219) | the account's open cart | area lookup | the shop blocks servers → `RUNNER=external`; guest mode stays the price files |
| Osher Ad | — (no online shop) | — | — | credentials are ignored (`account: false`) |

Exact endpoints, bodies and evidence live in the header of each `lib/providers/<id>.js`.

## Design

- **Registry** (`lib/providers/index.js`): `modeFor` unchanged for password chains. A provider
  with `otp: true` is also in account mode with `OTP_SECRET` plus `HOUSEHOLD_PHONE` (the one number for every chain; the
  account's number, which the run sends itself; Rami Levy, `otpByEmail`, signs in with `USER` =
  the email and the code goes to the phone). `handoverToken: true` accepts `PROVIDER_<ID>_TOKEN`.
  A provider with `account: false` never is in account mode. A provider with `forMode(mode)`
  is a different object per mode (Keshet Teamim: shop vs price files); `withMode` /
  `providerById(id, env)` / `enabledProviders(env)` resolve it, and the runner, the products API
  and the CLI all go through them.
- **Captchas** (decided while implementing): Rami Levy requires a reCAPTCHA token on its sign-in
  call, Hatzi Hinam's and Tiv Taam's forms attach one too. The app sends the field empty and reports
  the site's answer; solving or spoofing a captcha is out, like bot-protection bypasses. Where the
  site insists, the household hands over a session token from its own browser instead.
- **Guest fallback**: a sign-in that ends in `needs_2fa` / `captcha` / `token_expired` /
  `not_implemented` no longer skips the chain; if it has a guest mode the runner signs in as a guest
  and stores why the cart is not the household's in the provider row's note.
- **Provider contract**: `login(creds, delivery, { otp, fetchFn })`. `otp.wait(since)` resolves
  to the code the phone relayed after `since`, or null after two minutes; `otp.configured` says
  whether the relay is set up. Every other method is unchanged. A session carries `guest: false`
  and whatever the chain needs (`token`, cookies, cart id, store) — the runner treats it as opaque.
- **SMS relay** (`lib/otp.js`, `api/otp.js`, migration `0006_otp_codes.sql`): the phone forwards
  each verification SMS to `POST /api/otp` with `Authorization: Bearer <OTP_SECRET>`; the code is
  extracted (`extractCode`) and stored in `otp_codes` (provider guessed from the text/sender,
  may be null). `waitForCode` claims the newest unused code received after the request and
  keeps the run's heartbeat alive while polling. Codes are never logged. Old rows are pruned.
- **Runner** (`lib/ordering/run.js`): builds the `otp` helper per provider (step
  "ממתין לקוד מה-SMS…" while waiting), applies the guest fallback above, and shows a cart-level
  note (`cart.note`) next to the delivery and session notes.
- **CLI** (`scripts/order.js`): `login <id>` asks for the SMS code on stdin when the chain
  wants one and no relay is configured, so an account can be tried from a terminal.
- **Modes and pins**: product ids differ between a chain's two sources only for Keshet Teamim;
  its file says so. For the others the guest and account paths share ids, so pins carry over.
- **Research** (2026-09-26, four parallel read-only passes over the public bundles plus one curl
  per endpoint with bogus values; a throwaway anonymous cart at Shufersal, Yochananof and Rami Levy
  to see real filled-cart answers, emptied afterwards). Recorded answers became fixtures
  (`test/fixtures/shufersal/cart-*.html`, `ramilevy/cart.json`, `ramilevy/supply-dates.json`).
- **Safety**: no credential or code is ever logged or stored beyond `otp_codes` (pruned
  daily); provider errors stay truncated; bot-protection pages are still reported as `blocked`
  and never worked around.

## Files

```
.env.example                          every variable, grouped, with comments
db/migrations/0006_otp_codes.sql      otp_codes
lib/otp.js  api/otp.js                the relay
lib/providers/index.js                otp / account:false / forMode
lib/providers/ramilevy.js             OTP sign-in + account cart
lib/providers/shufersal.js            Hybris sign-in + account cart
lib/providers/yochananof.js           Magento customer token + customer cart
lib/providers/hazihinam.js            account token + the same cart calls
lib/providers/keshetteamim.js         shop (account) / price files (guest)
lib/providers/osherad.js              account: false
lib/providers/pricefiles.js           login never refuses; credentials just add a note
lib/ordering/run.js  scripts/order.js otp helper; providerById
test/otp.test.js + provider tests     every new path with stubbed fetch
README.md  CLAUDE.md                  env table, relay setup, per-chain facts
```

## Verification

- `npm test` (with `TEST_POSTGRES_URL` for the otp and runner tests).
- With real credentials, per chain: `npm run order -- login <id>`, then a run; adjust field
  names where a site answers differently from what its bundle suggested.
- The phone relay: send `{"text":"קוד 1234"}` to `/api/otp` with the secret → `200 {ok:true}`.
