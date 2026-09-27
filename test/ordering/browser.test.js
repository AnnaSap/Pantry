import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageRequest, pageResponse, pageFetch, createSniffer, browserOf, profileDir, explainBrowserError, settle, pageGate, HIDE_AUTOMATION } from '../../lib/ordering/browser.js';
import { jsonFetch } from '../../lib/providers/http.js';
import { runnerFor, modeFor, providerById, isEnabled, PROVIDERS, withFetch } from '../../lib/providers/index.js';
import tivtaam from '../../lib/providers/tivtaam.js';
import ramilevy from '../../lib/providers/ramilevy.js';
import shufersal from '../../lib/providers/shufersal.js';
import yochananof from '../../lib/providers/yochananof.js';
import hazihinam from '../../lib/providers/hazihinam.js';
import keshetteamim, { shop as keshetShop } from '../../lib/providers/keshetteamim.js';
import osherad from '../../lib/providers/osherad.js';

// A Playwright page as far as pageFetch sees it: evaluate(fn, arg) → what the page's fetch answered.
const fakePage = answer => {
  const seen = [];
  return { seen, evaluate: async (fn, arg) => { seen.push(arg); return typeof answer === 'function' ? answer(arg) : answer; }, waitForLoadState: async () => {} };
};

test('pageRequest drops the headers a page cannot set and follows redirects itself', () => {
  const r = pageRequest(new URL('https://x.test/a?q=1'), {
    method: 'POST', redirect: 'manual', body: '{"a":1}',
    headers: { 'user-agent': 'UA', cookie: 'a=b', Referer: 'https://x.test', authorization: 'Bearer T', ecomtoken: 'E', 'content-type': 'application/json', skip: undefined },
  });
  assert.deepEqual(r, { url: 'https://x.test/a?q=1', method: 'POST', redirect: 'follow', body: '{"a":1}',
                        headers: { authorization: 'Bearer T', ecomtoken: 'E', 'content-type': 'application/json' } });
  assert.deepEqual(pageRequest('https://x.test/'), { url: 'https://x.test/', method: 'GET', redirect: 'follow', body: undefined, headers: {} });
});

test('pageResponse looks like a fetch Response to the providers', async () => {
  const r = pageResponse({ status: 201, url: 'https://x.test/y', headers: { 'Content-Type': 'application/json', location: '/z' }, text: '{"ok":1}' });
  assert.deepEqual([r.ok, r.status, r.url, r.headers.get('content-type'), r.headers.get('LOCATION'), r.headers.get('nope')], [true, 201, 'https://x.test/y', 'application/json', '/z', null]);
  assert.deepEqual(r.headers.getSetCookie(), []);
  assert.deepEqual(await r.json(), { ok: 1 });
  assert.equal(pageResponse({ status: 404 }).ok, false);
});

test('pageFetch carries jsonFetch through the page, including errors and the blocked check', async () => {
  const page = fakePage({ status: 200, headers: {}, text: '{"a":[1]}' });
  assert.deepEqual(await jsonFetch('https://x.test/api', { method: 'POST', body: { q: 1 }, headers: { ecomtoken: 'E' }, fetchFn: pageFetch(page) }), { a: [1] });
  assert.equal(page.seen[0].method, 'POST');
  assert.equal(page.seen[0].body, '{"q":1}');
  assert.equal(page.seen[0].headers.ecomtoken, 'E');
  assert.equal(page.seen[0].headers['user-agent'], undefined, 'the page sends its own');

  const cf = fakePage({ status: 403, headers: {}, text: '<!DOCTYPE html>\n<html><head><title>Attention Required! | Cloudflare</title>' });
  await assert.rejects(jsonFetch('https://x.test/api', { fetchFn: pageFetch(cf) }), e => e.code === 'blocked' && /Cloudflare/.test(e.message));
});

test('pageFetch gives up when the caller aborts, and retries once after a navigation', async () => {
  const slow = { evaluate: () => new Promise(() => {}), waitForLoadState: async () => {} };
  const ctrl = new AbortController();
  const p = pageFetch(slow)('https://x.test/', { signal: ctrl.signal });
  ctrl.abort();
  await assert.rejects(p, e => e.name === 'AbortError');

  let n = 0;
  const flaky = { evaluate: async () => { if (n++ === 0) throw new Error('Execution context was destroyed, most likely because of a navigation'); return { status: 200, text: 'ok' }; }, waitForLoadState: async () => {} };
  assert.equal(await (await pageFetch(flaky)('https://x.test/')).text(), 'ok');
  assert.equal(n, 2);
});

test('withFetch hands its fetchFn to every provider call and keeps the other options', async () => {
  const got = [];
  const p = {
    id: 'x', name: 'X',
    resolveDelivery: async (a, s, o) => got.push(['delivery', a, s, o]),
    search: async (q, o) => got.push(['search', q, o]),
    login: async (c, d, o) => got.push(['login', c, d, o]),
    setCart: async (s, l, o) => got.push(['setCart', s, l, o]),
  };
  const f = async () => {};
  const b = withFetch(p, f);
  await b.resolveDelivery('addr');
  await b.search('q', { limit: 3 });
  await b.login({ user: 'u' }, { d: 1 }, { otp: 'o' });
  await b.setCart('s', []);
  assert.deepEqual(got.map(g => g.at(-1)), [{ fetchFn: f }, { limit: 3, fetchFn: f }, { otp: 'o', fetchFn: f }, { fetchFn: f }]);
  assert.equal(got[0][2], null);
  assert.equal(b.name, 'X');
});

test('the sniffer keeps the last session header per host, without "Bearer"', () => {
  const s = createSniffer();
  s.record('https://api.shop.test/graphql', { authorization: 'Bearer one', accept: '*/*' });
  s.record('https://api.shop.test/graphql', { authorization: 'Bearer two' });
  s.record('https://other.test/x', { authorization: 'Bearer nope', ecomtoken: 'E1' });
  s.record('https://api.shop.test/x', { authorization: 'Bearer null' });
  s.record('not a url', { authorization: 'x' });
  assert.equal(s.last('authorization', /^api\.shop\.test$/), null, 'a "null" token is no token');
  s.record('https://api.shop.test/x', { authorization: 'Bearer two' });
  assert.equal(s.last('authorization', /^api\.shop\.test$/), 'two');
  assert.equal(s.last('ecomtoken', /other\.test/), 'E1');
  assert.equal(s.last('authorization', /^nothing$/), null);
  s.clear();
  assert.equal(s.last('ecomtoken', /other\.test/), null);
});

test('registry: RUNNER=browser puts a chain in account mode with no credentials; chains without a browser block ignore it', () => {
  const env = { PROVIDER_RAMILEVY_RUNNER: 'Browser', PROVIDER_KESHETTEAMIM_RUNNER: 'browser', PROVIDER_OSHERAD_RUNNER: 'browser' };
  assert.equal(runnerFor(ramilevy, env), 'browser');
  assert.equal(modeFor(ramilevy, env), 'account');
  assert.equal(runnerFor(keshetteamim, env), 'browser', 'its account variant (the shop) has a browser block');
  assert.equal(providerById('keshetteamim', env), keshetShop);
  assert.equal(runnerFor(osherad, env), 'vercel', 'no shop to sign in to');
  assert.equal(modeFor(osherad, env), 'guest');
  for (const id of ['tivtaam', 'ramilevy', 'shufersal', 'yochananof', 'hazihinam', 'keshetteamim', 'victory']) assert.ok(browserOf(PROVIDERS[id]), id);
  assert.equal(isEnabled(tivtaam, { PROVIDER_TIVTAAM_RUNNER: 'browser', PROVIDER_TIVTAAM_GUEST: '0' }), true);
  assert.match(profileDir({}), /\.pantry[/\\]browser$/);
  assert.equal(profileDir({ PANTRY_BROWSER_PROFILE: '/p' }), '/p');
});

// What a provider's browser.session gets from lib/ordering/browser.js.
const looking = ({ sniffed = {}, storage = {}, fetchFn = async () => { throw new Error('no fetch expected'); } } = {}) => ({
  fetchFn, delivery: { branchId: '7', branchName: 'סניף', deliveryFee: 30 },
  sniffed: (header, re) => Object.entries(sniffed).find(([k]) => k.startsWith(header + ' ') && re.test(k.split(' ')[1]))?.[1] ?? null,
  storage: async k => storage[k] ?? null,
});

test('browser sessions: SelfPoint and Yochananof take the token the site sends; a guest page has none', async () => {
  assert.equal(await tivtaam.browser.session(looking(), tivtaam), null);
  const s = await tivtaam.browser.session(looking({ sniffed: { 'authorization www.tivtaam.co.il': 'TOK' } }), tivtaam);
  assert.deepEqual([s.guest, s.token, s.branchId, s.deliveryFee], [false, 'TOK', '7', 30]);
  assert.equal(await tivtaam.browser.session(looking({ sniffed: { 'authorization evil.tivtaam.co.il.test': 'X' } }), tivtaam), null, 'only the shop host counts');
  assert.equal(await keshetShop.browser.session(looking({ sniffed: { 'authorization www.tivtaam.co.il': 'TOK' } }), keshetShop), null, 'each shop its own host');

  assert.equal(await yochananof.browser.session(looking(), yochananof), null);
  const calls = [];
  const fetchFn = async (url, init) => { calls.push(init); return { ok: true, status: 200, text: async () => JSON.stringify({ data: { customer: { email: 'home@x.il' } } }) }; };
  const y = await yochananof.browser.session(looking({ sniffed: { 'authorization api.yochananof.co.il': 'JWT' }, fetchFn }), yochananof);
  assert.deepEqual([y.guest, y.token, y.userId, y.branchId], [false, 'JWT', 'home@x.il', '7']);
  assert.equal(calls[0].headers.authorization, 'Bearer JWT', 'the token is confirmed with { customer }');
});

test('browser sessions: Rami Levy reads the signed-in user from the page storage', async () => {
  assert.equal(await ramilevy.browser.session(looking({ storage: { ramilevy: { authuser: { user: null, guestToken: 'G' } } } }), ramilevy), null);
  const s = await ramilevy.browser.session(looking({ storage: { ramilevy: { authuser: { user: { id: 1, token: 'ECOM' } } } } }), ramilevy);
  assert.deepEqual([s.guest, s.token, s.branchId], [false, 'ECOM', '7']);
});

test('browser sessions: Shufersal is signed in when /my-account does not end on the login page', async () => {
  const at = url => async () => ({ ok: true, status: 200, url, text: async () => '' });
  assert.equal(await shufersal.browser.session(looking({ fetchFn: at('https://www.shufersal.co.il/online/he/login') })), null);
  const s = await shufersal.browser.session(looking({ fetchFn: at('https://www.shufersal.co.il/online/he/my-account') }));
  assert.deepEqual([s.guest, s.token, s.branchId], [false, 'cookie', '7']);
});

test('browser sessions: Hatzi Hinam is a cookie session, and its cart calls go out without a bearer', async () => {
  const guestInfo = { IsOK: true, Results: { UserInfo: null } };
  const reply = body => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  assert.equal(await hazihinam.browser.session(looking({ fetchFn: async () => reply(guestInfo) })), null);
  const s = await hazihinam.browser.session(looking({ fetchFn: async () => reply({ IsOK: true, Results: { UserInfo: { Id: 9 }, IsCart: true } }) }));
  assert.deepEqual([s.guest, s.cookie, s.token, s.userId, s.hadCart], [false, true, null, 9, true]);

  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('getItemsInCart')) return reply({ IsOK: true, Results: { CartItems: { Items: [{ Id: 5, Name: 'חלב', Price_NET: 7, IsInStock: true, Cart: { Quantity: 2 } }] } } });
    if (String(url).includes('cartSummary')) return reply({ IsOK: true, Results: { CartSummary: { Price_NET_TOTAL: 14, Price_Shipping: 35.9 } } });
    return reply({ IsOK: true, Results: {} });
  };
  const cart = await hazihinam.setCart(s, [{ productId: '5', qty: 2, soldBy: 'unit' }], { fetchFn });
  assert.ok(calls.some(c => c.url.includes('removeItemsInCart')), 'the account cart is emptied first');
  assert.ok(calls.every(c => !c.init.headers.authorization), 'no bearer: the page cookie is the account');
  assert.equal(calls.some(c => c.url.includes('general/init')), false);
  assert.deepEqual([cart.subtotal, cart.deliveryFee, cart.raw.guest, cart.lines[0].lineTotal], [14, 35.9, false, 14]);
});

test('hazihinam: inside the browser general/init has no guest token, and search goes out on the cookie', async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    const body = String(url).includes('general/init') ? { IsOK: true, Results: { AnonymousToken: null } } : { IsOK: true, Results: { Items: [] } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  // login() drops the cached guest token, as a new run does.
  await hazihinam.login({}, {}, { fetchFn }).catch(() => {});
  calls.length = 0;
  assert.deepEqual(await hazihinam.search('חלב', { fetchFn }), []);
  const s = calls.find(c => c.url.includes('getItemsBySearch'));
  assert.equal(s.init.headers.authorization, undefined);
});

test('explainBrowserError turns a crash into one line saying what failed and what to try', () => {
  const blocked = Object.assign(new Error('keshetteamim branches: האתר חוסם גישה משרתים (Cloudflare) — אפשר להריץ את הספק הזה ממחשב ביתי (PROVIDER_<ID>_RUNNER=external)'), { code: 'blocked', status: 403 });
  assert.equal(explainBrowserError(blocked, { name: 'קשת טעמים' }, 'delivery'),
    'קשת טעמים (איתור הסניף): האתר חוסם את הדפדפן האוטומטי (Cloudflare), גם כשבדפדפן הרגיל שלכם הוא נפתח. אפשר לנסות שוב עם --hide-automation (ואם גם אז, למחוק בדפדפן של האפליקציה את נתוני האתר); אחרת בהזמנה הרשת הזאת מתומחרת בלי חשבון (הקבצים שהרשת מפרסמת / עגלת אורח)');

  const timeout = Object.assign(new Error('page.goto: Timeout 60000ms exceeded.\nCall log:\n  - navigating to "https://www.tivtaam.co.il/", waiting until "load"'), { name: 'TimeoutError' });
  assert.equal(explainBrowserError(timeout, { name: 'טיב טעם' }, 'open'),
    'טיב טעם (פתיחת האתר): האתר לא נטען בזמן (https://www.tivtaam.co.il/) — בדקו את החיבור לאינטרנט ושהאתר נפתח בדפדפן רגיל, ונסו שוב');

  assert.match(explainBrowserError(new Error('page.evaluate: Target page, context or browser has been closed'), { name: 'שופרסל' }), /^שופרסל: הדפדפן או הלשונית נסגרו באמצע/);
  assert.match(explainBrowserError(new Error('page.goto: net::ERR_NAME_NOT_RESOLVED at https://x'), { name: 'רמי לוי' }, 'open'), /^רמי לוי \(פתיחת האתר\): שגיאת רשת \(net::ERR_NAME_NOT_RESOLVED\)/);
  assert.equal(explainBrowserError(Object.assign(new Error('cart → HTTP 500: oops\nmore'), { status: 500 }), { name: 'חצי חינם' }), 'חצי חינם: cart → HTTP 500: oops [HTTP 500]');
  assert.equal(explainBrowserError(new Error('boom'), null), 'boom');
});

test('settle answers as soon as the page holds a session, and gives up after the window', async () => {
  let t = 0, looks = 0;
  const clock = { now: () => t, sleep: async ms => { t += ms; }, pollMs: 500 };
  // Signed in: the first look that finds it ends the wait.
  const found = await settle(async () => (++looks >= 3 ? { token: 'x' } : null), 10_000, clock);
  assert.deepEqual(found, { token: 'x' });
  assert.equal(looks, 3);
  assert.equal(t, 1000);
  // Signed out: looks until the window closes, then null (one last look at the deadline).
  t = 0; looks = 0;
  assert.equal(await settle(async () => { looks++; return null; }, 2200, clock), null);
  assert.equal(t, 2200);
  assert.equal(looks, 6);
  // Already past the window: one look, no wait.
  t = 5000; looks = 0;
  assert.equal(await settle(async () => { looks++; return null; }, 1000, clock), null);
  assert.equal(looks, 1);
});

test('pageGate tells a check the browser can pass from a block page it cannot', () => {
  assert.equal(pageGate({ title: 'Just a moment...', text: 'Verifying you are human' }), 'check');
  assert.equal(pageGate({ title: 'www.victoryonline.co.il', challenge: true }), 'check');
  assert.equal(pageGate({ title: 'Attention Required! | Cloudflare', text: 'Sorry, you have been blocked\nYou are unable to access self-point.com' }), 'blocked');
  assert.equal(pageGate({ title: 'ויקטורי', text: 'Sorry, you have been blocked' }), 'blocked');
  // Cloudflare's script on an ordinary page is not a check.
  assert.equal(pageGate({ title: 'ויקטורי אונליין', text: 'מבצעים השבוע' }), null);
});

test('--hide-automation: Chrome starts without the automation switch and without navigator.webdriver', () => {
  assert.deepEqual(HIDE_AUTOMATION.ignoreDefaultArgs, ['--enable-automation']);
  assert.deepEqual(HIDE_AUTOMATION.args, ['--disable-blink-features=AutomationControlled']);
});
