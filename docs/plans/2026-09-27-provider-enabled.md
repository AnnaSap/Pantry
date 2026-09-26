# Switching a provider off: PROVIDER_<ID>_ENABLED

A chain is on as soon as it has credentials or a guest mode, and every chain
has a guest mode, so there was no way to stop using one short of `GUEST=0`
plus deleting its credentials. Yochananof is pick-up only and its pick-up
branches are too far from the household (2026-09-27), so it has to go for now.

## Design

- `PROVIDER_<ID>_ENABLED=false` (also `0`, `no`, `off`, any case) → `modeFor` answers
  `'off'` before looking at anything else. Unset or any other value → as before.
- Everything downstream already goes through `modeFor` / `isEnabled`: runs snapshot
  only enabled providers, the pin screen and `providerSummary` show it as off,
  `enabledProviders` drops it. `npm run order -- browser` (no ids) now skips
  disabled chains too.
- Credentials stay in the env, so switching back is deleting one line.
