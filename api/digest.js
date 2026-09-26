import { sql } from '../lib/core/db.js';
import { authConfigured, authorize } from '../lib/core/auth.js';
import { sendMail, mailConfigured, appUrl } from '../lib/core/mail.js';
import { compose, digestItems } from '../lib/inventory/digest.js';

// Two callers:
//   GET  from Vercel Cron (vercel.json), carrying CRON_SECRET — the weekly
//        cupboard email.
//   POST from the app's "send to email" button, carrying the visitor's
//        Supabase session — whichever list they're looking at, on demand.

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');

  let level, dedupe;
  if (req.method === 'POST') {
    if (!authConfigured) return res.status(500).json({ error: 'Supabase auth env vars are not set' });
    const auth = await authorize(req);
    if (!auth.ok) return res.status(auth.status).json({ error: auth.message });
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    level = body.level;
    dedupe = false;
  } else {
    // Without the secret anyone who finds the URL could trigger emails.
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers['authorization'] !== `Bearer ${secret}`) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    // Cron sends no query; ?level= and ?force=1 are for testing by hand.
    level = req.query?.level || 'weekly';
    dedupe = req.query?.force !== '1';
  }
  if (!['daily', 'weekly', 'cart'].includes(level)) return res.status(400).json({ error: 'unknown level' });

  if (!process.env.POSTGRES_URL || !mailConfigured()) {
    return res.status(503).json({ error: 'POSTGRES_URL, RESEND_API_KEY and DIGEST_TO must be set' });
  }

  try {
    // Cron delivery can repeat a run; claim today's slot first so only one sends.
    if (dedupe) {
      const claimed = await sql`
        insert into digest_log (level, sent_on)
        values (${level}, (now() at time zone 'Asia/Jerusalem')::date)
        on conflict do nothing returning level`;
      if (!claimed.length) return res.status(200).json({ level, sent: false, reason: 'already sent today' });
    }

    const { items, count } = await digestItems(sql, level);

    const sent = await sendMail(compose(level, items, count, appUrl()));

    if (!sent.ok) {
      // Release the slot so a retry later today can still send.
      if (dedupe) {
        await sql`delete from digest_log where level = ${level}
                  and sent_on = (now() at time zone 'Asia/Jerusalem')::date`;
      }
      return res.status(502).json({ error: 'email provider rejected the message' });
    }

    return res.status(200).json({ level, sent: true, items: items.length });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'digest failed' });
  }
}
