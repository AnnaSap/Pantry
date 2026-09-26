import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVIDERS, providerById, isEnabled, isDisabled, enabledProviders, runnerFor, credsFor, validateProvider, providerSummary, modeFor, fulfillmentOf } from '../../lib/providers/index.js';
import tivtaam from '../../lib/providers/tivtaam.js';
import ramilevy from '../../lib/providers/ramilevy.js';
import keshetteamim, { shop as keshetShop, files as keshetFiles } from '../../lib/providers/keshetteamim.js';
import osherad from '../../lib/providers/osherad.js';

// These checks are about credentials and guest mode, i.e. a chain built on
// Vercel; RUNNER defaults to the browser (see the test below).
const server = env => ({ ...Object.fromEntries(Object.keys(PROVIDERS).map(id => [`PROVIDER_${id.toUpperCase()}_RUNNER`, 'vercel'])), ...env });

test('registry: ids, enablement from env, runner placement', () => {
  assert.deepEqual(Object.keys(PROVIDERS).sort(), ['hazihinam', 'keshetteamim', 'osherad', 'ramilevy', 'shufersal', 'tivtaam', 'victory', 'yochananof']);
  assert.equal(providerById('nope'), null);
  const env = { PROVIDER_TIVTAAM_USER: 'u', PROVIDER_TIVTAAM_PASS: 'p', PROVIDER_RAMILEVY_USER: 'x' };
  assert.equal(isEnabled(tivtaam, server(env)), true);
  assert.equal(modeFor(tivtaam, server(env)), 'account');
  assert.equal(modeFor(ramilevy, server(env)), 'guest', 'an account needs both user and pass; without, guest');
  assert.deepEqual(enabledProviders(server(env)).map(p => p.id), ['tivtaam', 'ramilevy', 'shufersal', 'yochananof', 'hazihinam', 'keshetteamim', 'victory', 'osherad']);
  assert.deepEqual(credsFor(tivtaam, env), { user: 'u', pass: 'p', token: '', phone: '' });
  assert.equal(runnerFor(tivtaam, server(env)), 'vercel');
  assert.equal(runnerFor(tivtaam, server({ ...env, PROVIDER_TIVTAAM_RUNNER: 'External' })), 'external');
  assert.deepEqual(providerSummary(server(env)).find(p => p.id === 'tivtaam'), { id: 'tivtaam', name: 'טיב טעם', site: 'https://www.tivtaam.co.il', enabled: true, mode: 'account', runner: 'vercel', fulfillment: 'delivery' });
  // Without credentials Tiv Taam still prices the list as a guest; Rami Levy can't.
  assert.deepEqual(providerSummary(server({})).map(p => [p.id, p.mode, p.enabled]), [['tivtaam', 'guest', true], ['ramilevy', 'guest', true], ['shufersal', 'guest', true], ['yochananof', 'guest', true], ['hazihinam', 'guest', true], ['keshetteamim', 'guest', true], ['victory', 'guest', true], ['osherad', 'guest', true]]);
  assert.equal(modeFor(tivtaam, server({ PROVIDER_TIVTAAM_GUEST: '0' })), 'off');
  // ENABLED=false switches a chain off even with credentials; anything else leaves it alone.
  const yoAccount = { PROVIDER_YOCHANANOF_USER: 'u', PROVIDER_YOCHANANOF_PASS: 'p' };
  for (const v of ['false', 'FALSE', '0', 'no', ' off ']) assert.equal(modeFor(PROVIDERS.yochananof, server({ ...yoAccount, PROVIDER_YOCHANANOF_ENABLED: v })), 'off', v);
  for (const v of ['', 'true', '1']) assert.equal(isDisabled(PROVIDERS.yochananof, { PROVIDER_YOCHANANOF_ENABLED: v }), false, v);
  assert.equal(modeFor(PROVIDERS.yochananof, server({ ...yoAccount, PROVIDER_YOCHANANOF_ENABLED: 'true' })), 'account');
  assert.deepEqual(enabledProviders(server({ PROVIDER_YOCHANANOF_ENABLED: 'false' })).map(p => p.id).includes('yochananof'), false);
  assert.equal(providerSummary(server({ PROVIDER_YOCHANANOF_ENABLED: 'false' })).find(p => p.id === 'yochananof').enabled, false);
  // Osher Ad has nothing to sign in to; Keshet Teamim becomes its SelfPoint shop with an account.
  assert.equal(modeFor(osherad, server({ PROVIDER_OSHERAD_USER: 'u', PROVIDER_OSHERAD_PASS: 'p' })), 'guest');
  const kt = { PROVIDER_KESHETTEAMIM_USER: 'u', PROVIDER_KESHETTEAMIM_PASS: 'p' };
  assert.equal(modeFor(keshetteamim, server(kt)), 'account');
  assert.equal(providerById('keshetteamim', server(kt)), keshetShop);
  assert.equal(providerById('keshetteamim', server({})), keshetFiles);
  assert.equal(enabledProviders(server(kt)).find(p => p.id === 'keshetteamim'), keshetShop);
  assert.equal(keshetShop.cartUrl(), 'https://www.keshet-teamim.co.il/cart');
  // Rami Levy: email + the SMS relay, or a token from the browser; a password alone is nothing.
  assert.equal(modeFor(ramilevy, server({ PROVIDER_RAMILEVY_USER: 'me@x.il', OTP_SECRET: 's' })), 'account');
  assert.equal(modeFor(ramilevy, server({ PROVIDER_RAMILEVY_USER: 'me@x.il' })), 'guest');
  assert.equal(modeFor(ramilevy, server({ PROVIDER_RAMILEVY_TOKEN: 'tok' })), 'account');
  assert.deepEqual(credsFor(ramilevy, { PROVIDER_RAMILEVY_USER: 'me@x.il', HOUSEHOLD_PHONE: '050-123 4567', PROVIDER_RAMILEVY_TOKEN: ' t ' }), { user: 'me@x.il', pass: '', token: 't', phone: '0501234567' });
  assert.equal(credsFor(tivtaam, { PROVIDER_TIVTAAM_TOKEN: 'x' }).token, '', 'only a hand-over chain reads TOKEN');
  // Yochananof: a phone number stands in for a password when the relay is on.
  const yo = PROVIDERS.yochananof;
  assert.equal(modeFor(yo, server({ HOUSEHOLD_PHONE: '054-909 0330', OTP_SECRET: 's' })), 'account');
  assert.equal(modeFor(yo, server({ HOUSEHOLD_PHONE: '0549090330' })), 'guest');
  assert.equal(credsFor(tivtaam, { HOUSEHOLD_PHONE: '0549090330' }).phone, '', 'a password chain never carries the phone');
  assert.throws(() => validateProvider({ id: 'x', name: 'X', site: 's' }), /cartUrl must be a function/);
  assert.throws(() => validateProvider({ ...tivtaam, id: 'Bad-Id' }), /lowercase/);
});

test('runner: the browser unless RUNNER says otherwise; a chain the browser cannot build stays on Vercel', () => {
  assert.equal(runnerFor(tivtaam, {}), 'browser');
  assert.equal(modeFor(tivtaam, {}), 'account', 'the browser is the credential');
  assert.equal(runnerFor(tivtaam, { PROVIDER_TIVTAAM_RUNNER: ' Browser ' }), 'browser');
  assert.equal(runnerFor(tivtaam, { PROVIDER_TIVTAAM_RUNNER: 'vercel' }), 'vercel');
  assert.equal(modeFor(tivtaam, { PROVIDER_TIVTAAM_RUNNER: 'vercel' }), 'guest');
  assert.equal(runnerFor(tivtaam, { PROVIDER_TIVTAAM_RUNNER: 'external' }), 'external');
  assert.equal(runnerFor(osherad, {}), 'vercel');
  assert.equal(runnerFor(osherad, { PROVIDER_OSHERAD_RUNNER: 'browser' }), 'vercel');
  assert.equal(modeFor(PROVIDERS.yochananof, { PROVIDER_YOCHANANOF_ENABLED: 'false' }), 'off', 'ENABLED=false still wins');
  assert.deepEqual(providerSummary({}).map(p => [p.id, p.runner, p.mode]), [['tivtaam', 'browser', 'account'], ['ramilevy', 'browser', 'account'], ['shufersal', 'browser', 'account'], ['yochananof', 'browser', 'account'], ['hazihinam', 'browser', 'account'], ['keshetteamim', 'browser', 'account'], ['victory', 'browser', 'account'], ['osherad', 'vercel', 'guest']]);
});

test('fulfillment: Yochananof is pick-up only, Osher Ad has no online orders, the rest deliver', () => {
  assert.deepEqual(Object.fromEntries(providerSummary({}).map(p => [p.id, p.fulfillment])), {
    tivtaam: 'delivery', ramilevy: 'delivery', shufersal: 'delivery', yochananof: 'pickup',
    hazihinam: 'delivery', keshetteamim: 'delivery', victory: 'delivery', osherad: 'store',
  });
  assert.equal(fulfillmentOf(providerById('osherad', {})), 'store');
  const p = { ...PROVIDERS.tivtaam, fulfillment: 'drone' };
  assert.throws(() => validateProvider(p), /fulfillment must be one of/);
});
