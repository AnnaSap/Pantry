import { waitUntil, getDeadline } from '@vercel/functions';
import { sql } from '../lib/core/db.js';
import { authConfigured, authorize } from '../lib/core/auth.js';
import { createRunner } from '../lib/ordering/run.js';
import { providerSummary } from '../lib/providers/index.js';
import { deliveryAddress, missingDeliveryVars, addressText } from '../lib/core/delivery.js';
import { mailConfigured } from '../lib/core/mail.js';

// Automatic ordering.
//   GET  /api/order          the last runs + what this install can do
//   GET  /api/order?id=…     one run: providers, items
//   POST {action:'start'}    snapshot the shopping list, answer 202 {id}, and
//                            keep building the carts after the response
//                            (waitUntil; vercel.json gives this function 300 s)
//   POST {action:'continue', id}   pick a stale/waiting run up again
//   POST {action:'cancel', id}
//   POST {action:'ordered', id, ordered?}   the order was placed (false takes it back)

export const config = { maxDuration: 300 };

const runner = createRunner({
  sql,
  deadline: () => { try { return getDeadline()?.getTime() ?? null; } catch { return null; } },
});

// Runs the promise after the response went out. Outside Vercel (tests,
// `vercel dev` without the runtime) it just runs detached.
function background(promise) {
  const p = promise.catch(e => console.error('order run', e));
  try { if (process.env.VERCEL) waitUntil(p); } catch (e) { console.error(e); }
}

const errorText = {
  no_address: 'כתובת המשלוח לא הוגדרה בשרת (DELIVERY_CITY / DELIVERY_STREET / DELIVERY_HOUSE)',
  no_providers: 'אף ספק לא הוגדר בשרת (PROVIDER_<ID>_USER / _PASS, או PROVIDER_<ID>_GUEST שונה מ-0)',
  empty: 'רשימת הקניות ריקה',
  running: 'כבר רצה הזמנה',
};

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!process.env.POSTGRES_URL) return res.status(500).json({ error: 'POSTGRES_URL is not set' });
  if (!authConfigured) return res.status(500).json({ error: 'Supabase auth env vars are not set' });
  const auth = await authorize(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.message });

  try {
    if (req.method === 'GET') {
      const id = req.query?.id;
      if (id) {
        const detail = await runner.getRun(String(id));
        return detail ? res.status(200).json(detail) : res.status(404).json({ error: 'not found' });
      }
      const runs = await runner.listRuns(20);
      return res.status(200).json({
        runs,
        providers: providerSummary(),
        address: { ok: Boolean(deliveryAddress()), text: addressText(deliveryAddress()), missing: missingDeliveryVars() },
        mail: mailConfigured(),
        running: runs.some(r => r.status === 'running'),
      });
    }

    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST');
      return res.status(405).json({ error: 'method not allowed' });
    }
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const action = body.action || 'start';

    if (action === 'start') {
      const r = await runner.startRun({ startedBy: auth.email });
      if (r.error) return res.status(r.status).json({ error: r.error, message: errorText[r.error], id: r.id });
      background(runner.continueRun(r.id, { runner: 'vercel' }));
      return res.status(202).json({ id: r.id });
    }
    if (action === 'continue') {
      const detail = await runner.getRun(String(body.id || ''));
      if (!detail) return res.status(404).json({ error: 'not found' });
      if (!['stale', 'running'].includes(detail.run.status)) return res.status(409).json({ error: 'finished' });
      if (detail.run.status === 'running' && !detail.run.waiting) return res.status(409).json({ error: 'running', message: errorText.running });
      background(runner.continueRun(detail.run.id, { runner: 'vercel' }));
      return res.status(202).json({ id: detail.run.id });
    }
    if (action === 'cancel') {
      const ok = await runner.cancelRun(String(body.id || ''));
      return res.status(ok ? 200 : 409).json({ ok });
    }
    if (action === 'ordered') {
      const ok = await runner.markOrdered(String(body.id || ''), { ordered: body.ordered !== false, by: auth.email });
      return res.status(ok ? 200 : 409).json({ ok });
    }
    return res.status(400).json({ error: 'unknown action' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'order failed' });
  }
}
