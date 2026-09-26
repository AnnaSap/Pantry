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
//
// Reads .env.local (POSTGRES_URL, PROVIDER_*, DELIVERY_*, RESEND_*).

import { createInterface } from 'node:readline/promises';
import { PROVIDERS, providerById, providerSummary, credsFor } from '../lib/providers/index.js';
import { deliveryAddress, addressText } from '../lib/delivery.js';

const [cmd, ...args] = process.argv.slice(2);
const out = v => console.log(JSON.stringify(v, null, 2));

function provider(id) {
  const p = providerById(id);
  if (!p) { console.error(`unknown provider "${id}" — one of: ${Object.keys(PROVIDERS).join(', ')}`); process.exit(1); }
  return p;
}

async function withDb(fn) {
  if (!process.env.POSTGRES_URL) { console.error('POSTGRES_URL is not set'); process.exit(1); }
  const { sql } = await import('../lib/pantry.js');
  const { createRunner } = await import('../lib/ordering/run.js');
  try { await fn(createRunner({ sql }), sql); } finally { await sql.end(); }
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
      const otp = {
        configured: true,
        wait: async () => {
          const rl = createInterface({ input: process.stdin, output: process.stderr });
          try { return (await rl.question('הקוד מה-SMS: ')).trim(); } finally { rl.close(); }
        },
      };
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
        for (const runner of ['vercel', 'external']) out(await r.continueRun(started.id, { runner }));
        out(await r.getRun(started.id));
      });
      break;
    case 'run':
      await withDb(async r => {
        for (const runner of [process.env.RUNNER || 'external', 'vercel']) out(await r.continueRun(args[0], { runner }));
        out(await r.getRun(args[0]));
      });
      break;
    case 'status':
      await withDb(async r => out(args[0] ? await r.getRun(args[0]) : await r.listRuns(10)));
      break;
    default:
      console.error('usage: npm run order -- providers | search <provider> <q> | delivery <provider> | login <provider> | start | run <id> | status [id]');
      process.exit(1);
  }
} catch (e) {
  console.error(e);
  process.exitCode = 1;
}
