// The provider registry. A provider is a plain object (see tivtaam.js for the
// shape); adding a chain means one new file here and one entry in the list.
//
// Credentials come from the environment, one pair per provider (USER/PASS and
// guest mode matter only off the browser runner, which is the default):
//   PROVIDER_<ID>_USER, PROVIDER_<ID>_PASS      → account mode (the household's own cart)
//   PROVIDER_<ID>_ENABLED=false                 → the provider is off, whatever else is set
//   PROVIDER_<ID>_GUEST=0                       → no guest mode for this provider
//   PROVIDER_<ID>_RUNNER=browser (the default)  → built off-Vercel through a Chrome the
//                                                 household signed in to (lib/ordering/browser.js);
//                                                 the browser is the credential → account mode
//   PROVIDER_<ID>_RUNNER=external               → its cart is built off-Vercel
//                                                 (scripts/order.js run <id>)
//   PROVIDER_<ID>_RUNNER=vercel                 → built on Vercel with USER/PASS or as a guest
// <ID> is the provider id upper-cased: PROVIDER_TIVTAAM_USER. A provider
// with `otp: true` signs in with an SMS code: OTP_SECRET (lib/ordering/otp.js) replaces
// PASS, HOUSEHOLD_PHONE is the number the code goes to (Yochananof signs in
// with it; Rami Levy with USER = the account's email). `handoverToken: true`
// (Rami Levy) also accepts PROVIDER_<ID>_TOKEN, a session token from the browser.

import tivtaam from './tivtaam.js';
import ramilevy from './ramilevy.js';
import shufersal from './shufersal.js';
import yochananof from './yochananof.js';
import hazihinam from './hazihinam.js';
import keshetteamim from './keshetteamim.js';
import osherad from './osherad.js';
import victory from './victory.js';

const REQUIRED = ['id', 'name', 'site', 'cartUrl', 'resolveDelivery', 'search', 'login', 'setCart'];

// How the goods reach the household: 'delivery' (the default), 'pickup' (the
// chain only hands orders over at a branch: Yochananof; its "delivery fee" is
// the pick-up fee) or 'store' (no online orders at all: Osher Ad; the prices
// are for shopping at the branch, there is no fee).
export const FULFILLMENTS = ['delivery', 'pickup', 'store'];
export const fulfillmentOf = p => p?.fulfillment || 'delivery';

export function validateProvider(p) {
  for (const k of REQUIRED) {
    const want = ['id', 'name', 'site'].includes(k) ? 'string' : 'function';
    if (typeof p?.[k] !== want) throw new TypeError(`provider ${p?.id || '?'}: ${k} must be a ${want}`);
  }
  if (!/^[a-z][a-z0-9]*$/.test(p.id)) throw new TypeError(`provider id "${p.id}" must be lowercase letters/digits`);
  if (p.fulfillment !== undefined && !FULFILLMENTS.includes(p.fulfillment)) throw new TypeError(`provider ${p.id}: fulfillment must be one of ${FULFILLMENTS.join(', ')}`);
  return p;
}

export const PROVIDERS = Object.fromEntries([tivtaam, ramilevy, shufersal, yochananof, hazihinam, keshetteamim, victory, osherad].map(validateProvider).map(p => [p.id, p]));

export const providerById = (id, env = process.env) => withMode(PROVIDERS[id] || null, env);

const envKey = (p, k) => `PROVIDER_${p.id.toUpperCase()}_${k}`;

// `phone` is the household's number, where a code-by-SMS chain sends its
// code (HOUSEHOLD_PHONE, one for every chain); for such a chain USER may hold
// it instead.
export const digitsOf = v => String(v || '').replace(/[^\d+]/g, '');
export const householdPhone = (env = process.env) => digitsOf(env.HOUSEHOLD_PHONE);
export const credsFor = (p, env = process.env) => {
  const phone = p.otp === true ? householdPhone(env) : '';
  const user = (env[envKey(p, 'USER')] || '').trim();
  const pass = env[envKey(p, 'PASS')] || '';
  // A session token copied from the household's browser (PROVIDER_<ID>_TOKEN),
  // for a chain whose sign-in a server cannot complete (`handoverToken: true`).
  const token = p.handoverToken === true ? (env[envKey(p, 'TOKEN')] || '').trim() : '';
  // Without a password, a USER that looks like a phone number is the phone.
  return { user, pass, token, phone: phone || (p.otp === true && !pass && /^\+?[\d\s-]{9,}$/.test(user) ? user.replace(/[^\d+]/g, '') : '') };
};

// USER + PASS make an account. A provider that signs in with an SMS code
// (`otp: true`) also accepts PHONE (the account's number) plus the OTP relay
// (OTP_SECRET) — for Rami Levy that is the only way, Yochananof takes either.
// One with `account: false` (Osher Ad: no online shop) has nothing to sign in to.
const hasCreds = (p, env) => {
  if (p.account === false) return false;
  if (runnerFor(p, env) === 'browser') return true;
  const c = credsFor(p, env);
  if (c.token) return true;
  if (c.user && c.pass) return true;
  if (p.otp !== true || !(env.OTP_SECRET || '').trim()) return false;
  // Rami Levy signs in by email and texts the code; Yochananof by the phone number.
  return Boolean(c.phone || (p.otpByEmail === true && c.user));
};

// PROVIDER_<ID>_ENABLED=false (or 0 / no / off) switches a chain off
// entirely: no runs, no pins, no browser; credentials are kept for later.
export const isDisabled = (p, env = process.env) => ['false', '0', 'no', 'off'].includes((env[envKey(p, 'ENABLED')] || '').trim().toLowerCase());

// 'account' with credentials; 'guest' when the provider can price a cart
// without any (tivtaam); 'off' when disabled or neither. PROVIDER_<ID>_GUEST=0
// turns guest mode off for a provider that supports it.
export const modeFor = (p, env = process.env) => {
  if (isDisabled(p, env)) return 'off';
  if (hasCreds(p, env)) return 'account';
  if (p.guest === true && (env[envKey(p, 'GUEST')] || '').trim() !== '0') return 'guest';
  return 'off';
};

export const isEnabled = (p, env = process.env) => modeFor(p, env) !== 'off';

// A provider may be a different thing with an account than without (Keshet
// Teamim: its shop with one, the price files without). `forMode` hands back
// the variant for this install; every caller that is about to talk to the
// chain goes through here.
export const withMode = (p, env = process.env) => (p && typeof p.forMode === 'function' ? p.forMode(modeFor(p, env)) : p);

export const enabledProviders = (env = process.env) => Object.values(PROVIDERS).filter(p => isEnabled(p, env)).map(p => withMode(p, env));

// 'browser' only for a chain that declares how to read its session from the
// page (`browser`, on the account variant for a `forMode` provider). Unset
// RUNNER means the browser for such a chain, Vercel for the rest (Osher Ad).
const canBrowse = p => p.account !== false && Boolean(p.browser || (typeof p.forMode === 'function' && p.forMode('account')?.browser));
export const runnerFor = (p, env = process.env) => {
  const r = (env[envKey(p, 'RUNNER')] || '').trim().toLowerCase();
  if (r === 'external') return 'external';
  if (r === 'vercel' || !canBrowse(p)) return 'vercel';
  return r === 'browser' || r === '' ? 'browser' : 'vercel';
};

// What the app shows: every known provider, and whether this install can use it.
export const providerSummary = (env = process.env) => Object.values(PROVIDERS).map(p => ({
  id: p.id, name: p.name, site: p.site, enabled: isEnabled(p, env), mode: modeFor(p, env), runner: runnerFor(p, env),
  fulfillment: fulfillmentOf(p),
}));

// The provider with `fetchFn` put into every call's options, so the runner
// and autoPin can use a browser tab's fetch (lib/ordering/browser.js pageFetch)
// without knowing about browsers.
export function withFetch(p, fetchFn) {
  return {
    ...p,
    resolveDelivery: (address, session = null, opts = {}) => p.resolveDelivery(address, session, { ...opts, fetchFn }),
    search: (q, opts = {}) => p.search(q, { ...opts, fetchFn }),
    login: (creds, delivery, opts = {}) => p.login(creds, delivery, { ...opts, fetchFn }),
    setCart: (session, lines, opts = {}) => p.setCart(session, lines, { ...opts, fetchFn }),
  };
}
