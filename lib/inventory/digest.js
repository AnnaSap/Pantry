// The list emails: one check list (daily / weekly) or the shopping list
// ('cart'), grouped by category, as { subject, text, html }. api/digest.js
// decides when to send and who may ask; this is what the email says.

import { LEVELS, CATEGORIES } from './catalog.js';
import { esc } from '../core/mail.js';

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

export function compose(level, items, cartCount, appUrl) {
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

// The rows a digest lists, and how many items are on the shopping list now.
// "Missing" is derived: an item is on the shopping list while it's under its threshold.
export async function digestItems(sql, level) {
  const items = await sql`select name, min_qty as min, baseline_qty as baseline, qty, unit, category,
                                 qty < min_qty as missing from items
                          where ${level === 'cart' ? sql`qty < min_qty` : sql`level = ${level}`}
                          order by sort_order, name`;
  const [{ count }] = await sql`select count(*)::int as count from items where qty < min_qty`;
  return { items, count };
}
