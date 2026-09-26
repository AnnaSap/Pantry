// The provider registry. A provider is a plain object (see tivtaam.js for the
// shape); adding a chain means one new file here and one entry in the list.
//
// Credentials come from the environment, one pair per provider:
//   PROVIDER_<ID>_USER, PROVIDER_<ID>_PASS      → the provider is enabled
//   PROVIDER_<ID>_RUNNER=external               → its cart is built off-Vercel
//                                                 (scripts/order.js run <id>)
// <ID> is the provider id upper-cased: PROVIDER_TIVTAAM_USER.

import tivtaam from './tivtaam.js';
import ramilevy from './ramilevy.js';
import shufersal from './shufersal.js';
import yochananof from './yochananof.js';
import hazihinam from './hazihinam.js';
import keshetteamim from './keshetteamim.js';
import osherad from './osherad.js';

const REQUIRED = ['id', 'name', 'site', 'cartUrl', 'resolveDelivery', 'search', 'login', 'setCart'];

export function validateProvider(p) {
  for (const k of REQUIRED) {
    const want = ['id', 'name', 'site'].includes(k) ? 'string' : 'function';
    if (typeof p?.[k] !== want) throw new TypeError(`provider ${p?.id || '?'}: ${k} must be a ${want}`);
  }
  if (!/^[a-z][a-z0-9]*$/.test(p.id)) throw new TypeError(`provider id "${p.id}" must be lowercase letters/digits`);
  return p;
}

export const PROVIDERS = Object.fromEntries([tivtaam, ramilevy, shufersal, yochananof, hazihinam, keshetteamim, osherad].map(validateProvider).map(p => [p.id, p]));

export const providerById = id => PROVIDERS[id] || null;

const envKey = (p, k) => `PROVIDER_${p.id.toUpperCase()}_${k}`;

export const credsFor = (p, env = process.env) => ({
  user: (env[envKey(p, 'USER')] || '').trim(),
  pass: env[envKey(p, 'PASS')] || '',
});

const hasCreds = (p, env) => { const c = credsFor(p, env); return Boolean(c.user && c.pass); };

// 'account' with credentials; 'guest' when the provider can price a cart
// without any (tivtaam); 'off' otherwise. PROVIDER_<ID>_GUEST=0 turns guest
// mode off for a provider that supports it.
export const modeFor = (p, env = process.env) => {
  if (hasCreds(p, env)) return 'account';
  if (p.guest === true && (env[envKey(p, 'GUEST')] || '').trim() !== '0') return 'guest';
  return 'off';
};

export const isEnabled = (p, env = process.env) => modeFor(p, env) !== 'off';

export const enabledProviders = (env = process.env) => Object.values(PROVIDERS).filter(p => isEnabled(p, env));

export const runnerFor = (p, env = process.env) =>
  (env[envKey(p, 'RUNNER')] || '').trim().toLowerCase() === 'external' ? 'external' : 'vercel';

// What the app shows: every known provider, and whether this install can use it.
export const providerSummary = (env = process.env) => Object.values(PROVIDERS).map(p => ({
  id: p.id, name: p.name, site: p.site, enabled: isEnabled(p, env), mode: modeFor(p, env), runner: runnerFor(p, env),
}));
