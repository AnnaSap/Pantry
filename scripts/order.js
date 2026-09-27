// Ordering from the command line — the same code the app runs, without Vercel.
//
//   npm run order -- providers                  what's configured
//   npm run order -- search tivtaam "חלב 3%"     the provider's catalog
//   npm run order -- delivery tivtaam           which branch serves DELIVERY_*
//   npm run order -- login tivtaam              try the credentials (prints the session shape;
//                                               an SMS-code chain asks for the code here)
//   npm run order -- start                      snapshot the shopping list and build every cart here
//   npm run order -- run <id>                   continue a run (also the way an
//                                               "external" runner builds its provider's cart)
//   npm run order -- status <id>
//   npm run order -- browser [id…]              open Chrome on the chains built from the browser
//                                               (PROVIDER_<ID>_RUNNER=browser), say where the
//                                               household is signed in, wait while it signs in;
//                                               each tab closes once its chain is checked
//   … --hide-automation                         (browser, start, run) Chrome doesn't announce that
//                                               it is automated; off by default, for shops whose
//                                               Cloudflare blocks the automated Chrome
//
// start and run also build the browser chains: Chrome opens with its own
// profile (~/.pantry/browser), and a chain that isn't signed in waits for
// Enter while the household signs in in its tab.
//
// Reads .env.local (POSTGRES_URL, PROVIDER_*, DELIVERY_*, RESEND_*).

import { createInterface } from 'node:readline/promises';
import { PROVIDERS, providerById, providerSummary, credsFor, runnerFor, isEnabled, withFetch } from '../lib/providers/index.js';
import { deliveryAddress, addressText } from '../lib/core/delivery.js';
import { createBrowser, explainBrowserError, browserOf } from '../lib/ordering/browser.js';

// --hide-automation (anywhere on the line; browser, start, run): Chrome does
// not announce that it is automated — for shops whose Cloudflare blocks the
// automated Chrome. Off by default; see HIDE_AUTOMATION in lib/ordering/browser.js.
const argv = process.argv.slice(2);
const hideAutomation = argv.includes('--hide-automation');
const [cmd, ...args] = argv.filter(a => a !== '--hide-automation');
const out = v => console.log(JSON.stringify(v, null, 2));

function provider(id) {
  const p = providerById(id);
  if (!p) { console.error(`unknown provider "${id}" — one of: ${Object.keys(PROVIDERS).join(', ')}`); process.exit(1); }
  return p;
}

const ask = async q => {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try { return (await rl.question(q)).trim(); } finally { rl.close(); }
};

// Green for good news, red for bad, on a terminal only (and not with NO_COLOR).
const GREEN = 32, RED = 31;
const paint = (stream, code, text) => (stream.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text);

// The chain's site, on a line of its own (uncoloured) so the terminal makes it a link.
const siteOf = p => browserOf(p)?.home || p?.site || '';
const withSite = (line, p) => (siteOf(p) ? `${line}\n  ${siteOf(p)}` : line);

// Chrome opens only when a browser chain is reached. A chain that isn't
// signed in waits for the household: Enter looks again, "s" skips it. Chains
// are checked in parallel, so their questions take turns.
let asking = Promise.resolve();
const browser = {
  ...createBrowser({
    hideAutomation,
    log: { info: m => console.error(m) },
    onSignedOut: p => (asking = asking.then(async () =>
      (await ask(withSite(`לא מחוברים ל${p.name}. התחברו בלשונית שנפתחה ולחצו Enter (או s לדלג):`, p) + '\n> ')).toLowerCase() !== 's')),
    onChallenge: p => (asking = asking.then(async () =>
      (await ask(withSite(`${p.name} בודק שזה לא בוט (Cloudflare). אשרו בלשונית שנפתחה (תיבת הסימון, אם יש) ולחצו Enter (או s לדלג):`, p) + '\n> ')).toLowerCase() !== 's')),
  }),
  explain: explainBrowserError,
};

// An error as one readable line (the stack only with DEBUG=1).
const report = (e, line) => {
  const [first, ...rest] = String(line).split('\n');
  console.error([paint(process.stderr, RED, '✗ ' + first), ...rest].join('\n'));
  if (process.env.DEBUG) console.error(e);
};

async function withDb(fn) {
  if (!process.env.POSTGRES_URL) { console.error('POSTGRES_URL is not set'); process.exit(1); }
  const { sql } = await import('../lib/core/db.js');
  const { createRunner } = await import('../lib/ordering/run.js');
  try { await fn(createRunner({ sql, browser }), sql); } finally { await sql.end(); }
}

try {
  switch (cmd) {
    case 'providers':
      out({ providers: providerSummary(), address: addressText(deliveryAddress()) || '(DELIVERY_* not set)' });
      break;
    case 'search': {
      const p = provider(args[0]);
      const delivery = await p.resolveDelivery(deliveryAddress());
      out({ branch: delivery.branchName, note: delivery.note, products: await p.search(args.slice(1).join(' '), { limit: Number(process.env.LIMIT) || 10, delivery }) });
      break;
    }
    case 'delivery':
      out(await provider(args[0]).resolveDelivery(deliveryAddress()));
      break;
    case 'login': {
      const p = provider(args[0]);
      const delivery = await p.resolveDelivery(deliveryAddress());
      // A chain that signs in with an SMS code gets it from this terminal.
      const otp = { configured: true, wait: () => ask('הקוד מה-SMS: ') };
      const s = await p.login(credsFor(p), delivery, { otp });
      const mask = v => (typeof v === 'string' && v.length > 8 ? v.slice(0, 8) + '…' : v);
      out({ ...s, token: mask(s.token), cookies: s.cookies ? '(' + Object.keys(s.cookies).length + ' cookies)' : undefined, ecomtoken: mask(s.ecomtoken) });
      break;
    }
    case 'start':
      await withDb(async r => {
        const started = await r.startRun({ startedBy: 'cli' });
        if (started.error) { console.error('cannot start:', started); process.exitCode = 1; return; }
        console.log('run', started.id);
        for (const runner of ['vercel', 'external', 'browser']) out(await r.continueRun(started.id, { runner }));
        out(await r.getRun(started.id));
      });
      break;
    case 'run':
      await withDb(async r => {
        for (const runner of new Set([process.env.RUNNER || 'external', 'browser', 'vercel'])) out(await r.continueRun(args[0], { runner }));
        out(await r.getRun(args[0]));
      });
      break;
    case 'browser': {
      const ids = args.length ? args : Object.keys(PROVIDERS).filter(id => isEnabled(PROVIDERS[id]) && runnerFor(PROVIDERS[id]) === 'browser');
      if (!ids.length) { console.error('no provider has PROVIDER_<ID>_RUNNER=browser — name one: npm run order -- browser <id>'); process.exitCode = 1; break; }
      const address = deliveryAddress();
      // Every chain's tab at once; one failing (blocked, slow, closed tab)
      // doesn't stop the others. A failure names the site to try by hand.
      await Promise.all(ids.map(async id => {
        const p = provider(id);
        if (!p.browser) { console.error(`${id}: no browser support`); return; }
        let step = 'open', b = null;
        try {
          b = await browser.open(p);
          step = 'delivery';
          const delivery = await withFetch(p, b.fetchFn).resolveDelivery(address);
          step = 'session';
          const s = await b.session(delivery);
          const line = `${p.name}: ${s ? 'מחוברים' : 'לא מחוברים'}${delivery?.branchName ? ' · ' + delivery.branchName : ''}`;
          console.log(s ? paint(process.stdout, GREEN, '✓ ' + line) : withSite(paint(process.stdout, RED, '✗ ' + line), p));
        } catch (e) {
          report(e, withSite(explainBrowserError(e, p, step), p));
          process.exitCode = 1;
        } finally {
          await b?.close();
        }
      }));
      break;
    }
    case 'status':
      await withDb(async r => out(args[0] ? await r.getRun(args[0]) : await r.listRuns(10)));
      break;
    default:
      console.error('usage: npm run order -- providers | search <provider> <q> | delivery <provider> | login <provider> | start | run <id> | status [id] | browser [id…]  (browser/start/run: --hide-automation)');
      process.exit(1);
  }
} catch (e) {
  // Only `browser` talks through Chrome; elsewhere the error's own words are right.
  const oneLine = String(e?.message || e).split('\n')[0] + ([e?.code && `code ${e.code}`, e?.status && `HTTP ${e.status}`].filter(Boolean).join(', ').replace(/^(.+)$/, ' [$1]'));
  report(e, cmd === 'browser' ? withSite(explainBrowserError(e, PROVIDERS[args[0]]), PROVIDERS[args[0]]) : oneLine);
  process.exitCode = 1;
} finally {
  await browser.close();
}
