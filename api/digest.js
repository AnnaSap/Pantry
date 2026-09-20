import { sql, LEVELS, CATEGORIES, authConfigured, authorize } from '../lib/pantry.js';

// Two callers:
//   GET  from Vercel Cron (vercel.json), carrying CRON_SECRET — the weekly
//        cupboard email.
//   POST from the app's "send to email" button, carrying the visitor's
//        Supabase session — whichever list they're looking at, on demand.

const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

const unit = i => (i.unit ? ' ' + i.unit : '');
// On a check list: what's there against the baseline, and the threshold.
// On the shopping list: how many bring it back up to the baseline.
const stockText = i => `יש ${i.qty} מתוך ${i.baseline}${unit(i)} · סף ${i.min}`;
const buyText = i => `לקנות ${Math.max(1, i.baseline - i.qty)}${unit(i)}`;

function grouped(level, items) {
  const cats = CATEGORIES.filter(c => level === 'cart' || c.level === level);
  const groups = cats.map(c => ({ name: c.name, items: items.filter(i => i.category === c.id) }));
  const rest = items.filter(i => !cats.some(c => c.id === i.category));
  if (rest.length) groups.push({ name: 'ללא קטגוריה', items: rest });
  return groups.filter(g => g.items.length);
}

function compose(level, items, cartCount, appUrl) {
  const cart = level === 'cart';
  const heading = cart ? 'רשימת קניות' : `${LEVELS[level].check} — ${LEVELS[level].title}`;
  const missing = items.filter(i => i.missing);
  const groups = grouped(level, items);
  const date = new Date().toLocaleDateString('he-IL', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Jerusalem',
  });
  const count = (n, one, many) => n === 1 ? one : n + ' ' + many;
  const summary = cart
    ? (missing.length ? count(missing.length, 'פריט אחד', 'פריטים') + ' לקנייה' : 'הרשימה ריקה')
    : (missing.length ? count(missing.length, 'חוסר אחד', 'חוסרים') : 'הכל במלאי');
  // The shopping list email is nothing but missing items, so it skips the
  // per-row "missing" marks and the summary lines that would only repeat it.
  const cartLine = cart ? '' : 'ברשימת הקניות כרגע: ' + count(cartCount, 'פריט אחד', 'פריטים');
  const mark = i => i.missing && !cart;
  const detail = cart ? buyText : stockText;

  const subject = heading.replace(' — ', ' · ') + ' · ' + summary;

  const text = [
    heading, date, summary, '',
    ...groups.flatMap(g => [
      g.name,
      ...g.items.map(i => `${mark(i) ? '✗' : '☐'} ${i.name} (${detail(i)})${mark(i) ? ' — חסר' : ''}`),
      '',
    ]),
    ...(cartLine ? [cartLine] : []),
    appUrl,
  ].join('\n');

  const html = `<div dir="rtl" lang="he" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#12211F;max-width:520px;margin:0 auto;text-align:right">
  <div style="font-size:13px;color:#5F746D">${esc(date)}</div>
  <h1 style="font-size:22px;margin:4px 0 2px">${esc(heading)}</h1>
  <div style="font-size:17px;font-weight:bold;color:${missing.length ? '#A8740A' : '#3E7A52'}">${esc(summary)}</div>
  ${missing.length && !cart ? `<div style="font-size:14px;color:#5F746D;margin-top:2px">${missing.map(i => esc(i.name)).join(' · ')}</div>` : ''}
  ${groups.map(g => `
  <h2 style="font-size:15px;margin:22px 0 4px;color:#5F746D;border-bottom:1px solid #D5E0DA;padding-bottom:4px">${esc(g.name)}</h2>
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse">
    ${g.items.map(i => `<tr>
      <td style="padding:6px 0;${mark(i) ? 'font-weight:bold;color:#A8740A' : ''}">${mark(i) ? '✗' : '☐'}&nbsp; ${esc(i.name)}${mark(i) ? ' — חסר' : ''}</td>
      <td style="padding:6px 0;text-align:left;font-size:13px;color:#5F746D;white-space:nowrap">${esc(detail(i))}</td>
    </tr>`).join('')}
  </table>`).join('')}
  ${cartLine ? `<p style="margin-top:26px;font-size:14px;color:#5F746D">${esc(cartLine)}</p>` : ''}
  ${appUrl ? `<p><a href="${esc(appUrl)}" style="display:inline-block;padding:11px 20px;border-radius:9px;background:#E8B33C;color:#1A1204;font-weight:bold;text-decoration:none">לפתיחת הרשימה</a></p>` : ''}
</div>`;

  return { subject, text, html };
}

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

  const to = (process.env.DIGEST_TO || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!process.env.POSTGRES_URL || !process.env.RESEND_API_KEY || !to.length) {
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

    const items = await sql`select name, min_qty as min, baseline_qty as baseline, qty, unit, category, missing from items
                            where ${level === 'cart' ? sql`missing` : sql`level = ${level}`}
                            order by sort_order, name`;
    const [{ count }] = await sql`select count(*)::int as count from items where missing`;

    const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const mail = compose(level, items, count, process.env.APP_URL || (host ? 'https://' + host : ''));

    const sent = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + process.env.RESEND_API_KEY,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.DIGEST_FROM || 'Pantry <onboarding@resend.dev>',
        to, ...mail,
      }),
    });

    if (!sent.ok) {
      console.error('resend', sent.status, await sent.text());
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
