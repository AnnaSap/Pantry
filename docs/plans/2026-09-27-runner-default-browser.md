# The browser runner by default

The household builds its carts through its own signed-in Chrome
(`npm run order -- browser`): no captchas, SMS relays or blocked servers.
`.env.local` already set `PROVIDER_<ID>_RUNNER=browser` for almost every chain.
Make that the default instead of something to set per chain.

## Design

- `runnerFor`: `external` → external; `vercel` → vercel; empty or `browser` →
  browser for a chain that can be read from a page (`browser` block, or on its
  `forMode('account')` variant), vercel otherwise (Osher Ad: no online shop).
  Any other value → vercel, as before.
- A browser chain is in account mode (unchanged), so USER/PASS and guest mode
  only matter with `RUNNER=vercel` or `external`.
- `ENABLED=false` still wins over everything.

## Consequence for production

On Vercel an unset RUNNER now means "leave this chain to the home browser":
a run started from the app stays pending for those chains until
`npm run order -- browser` builds them. A chain the server should build needs
`PROVIDER_<ID>_RUNNER=vercel` in Vercel's env.
