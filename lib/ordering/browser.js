// The browser runner: builds a chain's cart through a real Chrome on the
// household's machine, signed in by the household (captchas, SMS codes and
// all). Nothing here signs in or gets past a challenge by itself.
//
// How: every provider method already takes a `fetchFn`. pageFetch() makes one
// that runs fetch() inside a tab on the chain's own site, so the site's API is
// called with the browser's cookies, Cloudflare clearance and home IP, and all
// provider code stays as it is. The session comes from what the signed-in page
// already holds (each provider's `browser.session`), read from its storage or
// from the headers of the site's own requests.
//
// Only scripts/ imports this file (it pulls in playwright-core, a
// devDependency), so it never reaches the Vercel bundle.
//
//   PANTRY_BROWSER_PROFILE   the Chrome profile (default ~/.pantry/browser); it holds live
//                            sessions, keep it private
//   PANTRY_BROWSER_CHANNEL   'chrome' (default, the installed Google Chrome) | 'chromium'
//                            (Playwright's own build: `npx playwright-core install chromium`)

import os from 'node:os';
import path from 'node:path';

// Headers a page may not set (the browser sends its own) and ones that only
// make sense to a server-side fetch.
const FORBIDDEN = new Set(['user-agent', 'cookie', 'host', 'content-length', 'connection', 'referer', 'origin', 'accept-encoding']);

// A fetch() call as the page will make it. `redirect: 'manual'` would give the
// page an opaque answer (no status, no Location), so the page follows.
// Credentials stay at the default ('same-origin'): 'include' makes
// cross-origin APIs refuse (verified on api.yochananof.co.il).
export function pageRequest(url, init = {}) {
  const headers = {};
  for (const [k, v] of Object.entries(init.headers || {})) {
    if (v === undefined || v === null || FORBIDDEN.has(k.toLowerCase())) continue;
    headers[k] = String(v);
  }
  return {
    url: String(url),
    method: init.method || 'GET',
    headers,
    body: init.body === undefined || init.body === null ? undefined : String(init.body),
    redirect: init.redirect === 'manual' ? 'follow' : (init.redirect || 'follow'),
  };
}

// What the page handed back → the subset of Response the providers use.
// Set-Cookie never reaches page scripts; the browser keeps the cookies itself.
export function pageResponse({ status, statusText = '', url = '', headers = {}, text = '' }) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status, statusText, url, ok: status >= 200 && status < 300,
    headers: { get: k => h[String(k).toLowerCase()] ?? null, getSetCookie: () => [], has: k => String(k).toLowerCase() in h },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

// An error from a browser chain → one line the household can act on, in
// Hebrew: what failed, where, and what to try. `step` says what the runner
// was doing ('open' | 'delivery' | 'session' | anything else).
const STEP = { open: 'פתיחת האתר', delivery: 'איתור הסניף', session: 'בדיקת ההתחברות' };
export function explainBrowserError(e, p, step = '') {
  const where = STEP[step] ? ` (${STEP[step]})` : '';
  const name = (p?.name || p?.id || '') + where;
  const msg = String(e?.message || e || '');
  const first = msg.split('\n')[0].trim();
  if (e?.code === 'blocked') {
    const by = msg.match(/\(([^)]+)\)/)?.[1] || 'הגנה מבוטים';
    return `${name ? name + ': ' : ''}האתר חוסם את הדפדפן האוטומטי (${by}), גם כשבדפדפן הרגיל שלכם הוא נפתח. אפשר לנסות שוב עם --hide-automation (ואם גם אז, למחוק בדפדפן של האפליקציה את נתוני האתר); אחרת בהזמנה הרשת הזאת מתומחרת בלי חשבון (הקבצים שהרשת מפרסמת / עגלת אורח)`;
  }
  if (e?.name === 'TimeoutError' || /Timeout \d+ms exceeded/.test(msg)) {
    const url = msg.match(/navigating to "([^"]+)"/)?.[1] || p?.browser?.home || '';
    return `${name ? name + ': ' : ''}האתר לא נטען בזמן${url ? ` (${url})` : ''} — בדקו את החיבור לאינטרנט ושהאתר נפתח בדפדפן רגיל, ונסו שוב`;
  }
  if (/has been closed|Target closed|browser has disconnected/i.test(msg)) {
    return `${name ? name + ': ' : ''}הדפדפן או הלשונית נסגרו באמצע — הריצו שוב והשאירו את החלון פתוח`;
  }
  if (/net::ERR_/.test(msg)) {
    return `${name ? name + ': ' : ''}שגיאת רשת (${msg.match(/net::ERR_[A-Z_]+/)[0]}) — בדקו את החיבור לאינטרנט ונסו שוב`;
  }
  const detail = [e?.code && `code ${e.code}`, e?.status && `HTTP ${e.status}`].filter(Boolean).join(', ');
  return `${name ? name + ': ' : ''}${first || 'שגיאה לא ידועה'}${detail ? ` [${detail}]` : ''}`;
}

const NAVIGATING = /Execution context was destroyed|navigation/i;
const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

// A fetchFn that runs in `page`. Honours the caller's AbortSignal (jsonFetch's
// timeout) and retries once when the page navigated under the call.
export function pageFetch(page) {
  return async (url, init = {}) => {
    const req = pageRequest(url, init);
    const call = () => page.evaluate(async r => {
      const res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body, redirect: r.redirect });
      return { status: res.status, statusText: res.statusText, url: res.url, headers: Object.fromEntries(res.headers), text: await res.text() };
    }, req);
    const signal = init.signal;
    if (signal?.aborted) throw abortError();
    const run = call().catch(async e => {
      if (!NAVIGATING.test(String(e?.message))) throw e;
      await page.waitForLoadState('load').catch(() => {});
      return call();
    });
    const out = await (signal
      ? Promise.race([run, new Promise((_, reject) => signal.addEventListener('abort', () => reject(abortError()), { once: true }))])
      : run);
    return pageResponse(out);
  };
}

// Remembers the last value of the headers a site's own requests carry its
// session in. `last('authorization', /^api\.yochananof\.co\.il$/)` → the
// token without "Bearer ", or null. Values stay in memory only.
export const SNIFFED = ['authorization', 'ecomtoken'];
export function createSniffer() {
  const seen = []; // [{ host, header, value }]
  return {
    record(url, headers) {
      let host;
      try { host = new URL(url).host; } catch { return; }
      for (const header of SNIFFED) {
        const v = headers?.[header];
        if (!v) continue;
        const i = seen.findIndex(s => s.host === host && s.header === header);
        const row = { host, header, value: String(v).replace(/^Bearer\s+/i, '').trim() };
        if (i >= 0) seen[i] = row; else seen.push(row);
      }
    },
    last(header, hostRe) {
      for (let i = seen.length - 1; i >= 0; i--) {
        const s = seen[i];
        if (s.header === header && hostRe.test(s.host) && s.value && !/^(null|undefined)$/.test(s.value)) return s.value;
      }
      return null;
    },
    clear() { seen.length = 0; },
  };
}

// Whether a provider can run in the browser at all: it (or its account
// variant, for Keshet Teamim) declares a `browser` block.
export const browserOf = p => p?.browser || (typeof p?.forMode === 'function' ? p.forMode('account')?.browser : null) || null;

export const profileDir = (env = process.env) => (env.PANTRY_BROWSER_PROFILE || '').trim() || path.join(os.homedir(), '.pantry', 'browser');

// Asks `look()` until it answers, or until `until` (ms since the epoch) has
// passed; the last answer (null) then stands. A signed-in page answers on the
// first or second look, so nobody waits for a page that is already there.
export async function settle(look, until, { pollMs = 500, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (;;) {
    const v = await look();
    if (v || now() >= until) return v || null;
    await sleep(Math.min(pollMs, Math.max(0, until - now())));
  }
}

// Whether the tab shows a bot-protection check instead of the site
// (Cloudflare's "Just a moment…" / "Attention Required"). Judged by the page's
// title and its challenge markup: Cloudflare also puts its challenge script
// on ordinary pages, so the script alone says nothing.
// Two kinds: a check the browser (or the household, with a tick) can pass,
// and a block page ("Sorry, you have been blocked") no waiting changes.
//   pageGate({ title, text, challenge }) → 'check' | 'blocked' | null
export function pageGate({ title = '', text = '', challenge = false } = {}) {
  if (/Sorry, you have been blocked|You are unable to access/i.test(text) || /^Attention Required/i.test(title)) return 'blocked';
  if (challenge || /Just a moment|Checking your browser|One more step|רק רגע/i.test(title)) return 'check';
  return null;
}
const CHALLENGE_MARKUP = '#challenge-form, #challenge-running, #challenge-stage, #cf-challenge-running, .cf-browser-verification';
async function gateOf(page) {
  try {
    return pageGate(await page.evaluate(markup => ({
      title: document.title,
      text: (document.body?.innerText || '').slice(0, 2000),
      challenge: !!document.querySelector(markup),
    }), CHALLENGE_MARKUP));
  } catch { return 'check'; } // navigating (the check handing over to the site): not there yet
}
const blockedError = (p, why) => Object.assign(new Error(`${p.name}: ${why} (Cloudflare)`), { code: 'blocked' });

// An opt-in exception to "no stealth", chosen by the household on 2026-09-27
// for shops whose Cloudflare blocks the automated Chrome (Victory, Keshet
// Teamim on SelfPoint): Chrome starts without --enable-automation (no
// "controlled by automated software" bar) and with navigator.webdriver
// false. Nothing else is disguised; no captcha is solved.
export const HIDE_AUTOMATION = {
  ignoreDefaultArgs: ['--enable-automation'],
  args: ['--disable-blink-features=AutomationControlled'],
};

// Launches Chrome on first use, one tab per chain; tabs may be opened in
// parallel. `onSignedOut(p)` is asked when a chain's page still holds no
// session after `settleMs`; it resolves true to look again (the CLI waits for
// Enter while the household signs in), false to give up. A site that opens on
// a bot-protection check gets `challengeMs` for the browser to pass it (a
// real Chrome usually does, by itself); then `onChallenge(p)` is asked the
// same way — the household ticks the box in the tab, the app never does.
// `hideAutomation` (the CLI's --hide-automation, off by default) launches
// Chrome without announcing that it is automated; see HIDE_AUTOMATION.
//   open(p)              → { fetchFn, session(delivery) → session | null, close() — the chain's tab }
//   close()              → the whole browser
export function createBrowser({ env = process.env, onSignedOut = async () => false, onChallenge = async () => false, log = console,
                                settleMs = 10_000, challengeMs = 20_000, pollMs = 1000, hideAutomation = false } = {}) {
  let launching = null;
  const tabs = new Map(); // provider id → Promise<{ page, sniffer, fetchFn, since }>

  // Once, even when several chains ask at the same time: a second
  // launchPersistentContext on the same profile would fail on its lock.
  function launch() {
    launching ||= start().catch(e => { launching = null; throw e; });
    return launching;
  }

  async function start() {
    let chromium, context;
    try { ({ chromium } = await import('playwright-core')); } catch {
      throw new Error('playwright-core לא מותקן — הריצו npm install (הוא ב-devDependencies)');
    }
    const channel = (env.PANTRY_BROWSER_CHANNEL || 'chrome').trim();
    const dir = profileDir(env);
    try {
      context = await chromium.launchPersistentContext(dir, { channel: channel === 'chromium' ? undefined : channel, headless: false, viewport: null,
                                                              ...(hideAutomation ? HIDE_AUTOMATION : {}) });
    } catch (e) {
      throw new Error(`לא הצלחתי לפתוח את הדפדפן (${channel}): ${String(e.message).split('\n')[0]} — התקינו Google Chrome או הגדירו PANTRY_BROWSER_CHANNEL=chromium`);
    }
    log.info?.(`browser profile: ${dir}${hideAutomation ? ' · automation hidden (--hide-automation)' : ''}`);
    return context;
  }

  function tab(p) {
    if (!tabs.has(p.id)) tabs.set(p.id, newTab(p).catch(e => { tabs.delete(p.id); throw e; }));
    return tabs.get(p.id);
  }

  async function newTab(p) {
    const b = browserOf(p);
    if (!b) throw new Error(`${p.name}: אין לספק הזה הרצה מהדפדפן`);
    const ctx = await launch();
    const page = await ctx.newPage();
    const sniffer = createSniffer();
    page.on('request', req => {
      if (!['xhr', 'fetch'].includes(req.resourceType())) return;
      req.allHeaders().then(h => sniffer.record(req.url(), h), () => {});
    });
    // The page is usable once its document is in; a shop's full 'load' may
    // never come (trackers, long polls), and the session is looked for while
    // the rest loads (open().session keeps looking for `settleMs`).
    try {
      await page.goto(b.home, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      // The site's API is only open to this tab once its check is passed.
      await passChallenge(page, p);
    } catch (e) {
      await page.close().catch(() => {});
      throw e;
    }
    return { page, sniffer, fetchFn: pageFetch(page), since: Date.now() };
  }

  async function passChallenge(page, p) {
    for (;;) {
      let gate = null;
      const passed = await settle(async () => {
        gate = await gateOf(page);
        return gate === 'check' ? null : true; // open, or blocked for good: stop looking
      }, Date.now() + challengeMs, { pollMs });
      if (gate === 'blocked') throw blockedError(p, 'האתר חסם את הדפדפן האוטומטי');
      if (passed) {
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        return;
      }
      if (!(await onChallenge(p))) throw blockedError(p, 'האתר לא עבר את בדיקת הבוטים בדפדפן');
    }
  }

  // What a provider's `browser.session` gets to look at.
  const lookers = t => ({
    fetchFn: t.fetchFn,
    sniffed: (header, hostRe) => t.sniffer.last(header, hostRe),
    storage: key => t.page.evaluate(k => {
      const v = localStorage.getItem(k);
      try { return JSON.parse(v); } catch { return v; }
    }, key),
  });

  async function open(p) {
    const pending = tab(p);
    const t = await pending;
    const b = browserOf(p);
    return {
      fetchFn: t.fetchFn,
      async session(delivery) {
        for (;;) {
          // The site's own requests (which carry its session) go out while
          // the page loads, so keep looking for a while after opening it.
          const look = () => b.session({ ...lookers(t), delivery }, p).catch(e => {
            if (NAVIGATING.test(String(e?.message))) return null; // looked mid-redirect: look again
            throw e;
          });
          const s = await settle(look, t.since + settleMs, { pollMs });
          if (s) return s;
          if (!(await onSignedOut(p))) return null;
          t.sniffer.clear();
          await t.page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
          t.since = Date.now();
        }
      },
      // Done with the chain: its tab goes (the cart and the session stay on
      // the site and in the profile). The next open(p) opens a fresh one.
      async close() {
        if (tabs.get(p.id) === pending) tabs.delete(p.id);
        await t.page.close().catch(() => {});
      },
    };
  }

  async function close() {
    if (launching) await launching.then(c => c.close(), () => {}).catch(() => {});
    launching = null; tabs.clear();
  }

  return { open, close };
}
