// The email a finished run sends: which provider is cheapest, what each cart
// holds, what's missing, and links to the carts (where the household approves
// the order by hand) and to the run page in the app.

import { esc, sendMail, appUrl } from '../core/mail.js';
import { PROVIDERS, fulfillmentOf } from '../providers/index.js';

export const PROVIDER_STATUS = {
  pending: 'ממתין', login: 'מתחבר', cart: 'בונה עגלה', pricing: 'מתמחר',
  done: 'העגלה מוכנה', failed: 'נכשל', skipped: 'דולג',
};
export const ITEM_STATUS = {
  matched: 'בעגלה', unpinned: 'לא נבחר מוצר', needs_weight: 'חסר משקל ליחידה',
  out_of_stock: 'אזל מהמלאי', not_found: 'המוצר לא נמצא', error: 'שגיאה',
};

export const money = n => n == null || Number.isNaN(Number(n)) ? '—' : '₪' + Number(n).toFixed(2);
const providerName = id => PROVIDERS[id]?.name || id;
// Yochananof only hands orders over at a branch; Osher Ad has no online
// orders, its prices are for shopping at the branch.
const fulfillment = id => fulfillmentOf(PROVIDERS[id]);
export const FEE_LABEL = { delivery: 'משלוח', pickup: 'איסוף', store: 'בסניף' };
const feeText = p => fulfillment(p.provider) === 'store' ? 'אין משלוח' : money(p.delivery_fee);
const branchText = p => !p.branch ? '' : (fulfillment(p.provider) === 'pickup' ? ' · איסוף מ' : fulfillment(p.provider) === 'store' ? ' · בסניף ' : ' · ') + p.branch;
// Osher Ad's "cart" link is its store list: there is no order to approve.
const cartLabel = p => fulfillment(p.provider) === 'store' ? `לסניפים של ${providerName(p.provider)}` : `לעגלה ב${providerName(p.provider)} — לאישור ההזמנה`;
const HOW = { pickup: ' (איסוף עצמי)', store: ' (קנייה בסניף)', delivery: '' };
const qtyText = i => i.sold_by === 'weight' ? `${i.qty} ק"ג` : `${i.qty ?? i.wanted_qty} יח׳`;

export function composeReport({ run, providers, items }, { base = appUrl() } = {}) {
  const date = new Date(run.started_at).toLocaleDateString('he-IL', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Jerusalem',
  });
  const done = providers.filter(p => p.status === 'done' && p.total != null).sort((a, b) => a.total - b.total);
  const best = done[0] || null;
  const link = base ? `${base.replace(/\/$/, '')}/#orders/${run.id}` : '';

  const headline = run.status === 'failed'
    ? 'ההזמנה האוטומטית נכשלה'
    : best ? `הכי זול: ${providerName(best.provider)}${HOW[fulfillment(best.provider)]} · ${money(best.total)}` : 'העגלות מוכנות';
  const subject = `הזמנה אוטומטית · ${run.item_count} פריטים · ${headline}`;

  const gapsOf = pid => items.filter(i => i.provider === pid && i.status !== 'matched');
  const linesOf = pid => items.filter(i => i.provider === pid && i.status === 'matched');

  const text = [
    `הזמנה אוטומטית — ${date}`, headline, '',
    ...providers.flatMap(p => [
      `${providerName(p.provider)}: ${PROVIDER_STATUS[p.status] || p.status}${branchText(p)}`,
      ...(p.status === 'done' ? [
        `  ${p.matched_count} מתוך ${run.item_count} בעגלה · סכום ${money(p.subtotal)} · ${fulfillment(p.provider) === 'store' ? feeText(p) : `${FEE_LABEL[fulfillment(p.provider)]} ${feeText(p)}`} · סה"כ ${money(p.total)}`,
        ...linesOf(p.provider).map(i => `  ☐ ${i.item_name} → ${i.product_name} · ${qtyText(i)} · ${money(i.line_total)}`),
        ...gapsOf(p.provider).map(i => `  ✗ ${i.item_name} — ${ITEM_STATUS[i.status] || i.status}`),
        ...(p.cart_url ? [`  ${fulfillment(p.provider) === 'store' ? 'סניפים' : 'לעגלה'}: ${p.cart_url}`] : []),
      ] : [`  ${p.error || ''}`]),
      '',
    ]),
    ...(link ? [`לפרטי ההזמנה: ${link}`] : []),
  ].join('\n');

  const td = 'padding:6px 8px;border-bottom:1px solid #D5E0DA;';
  const html = `<div dir="rtl" lang="he" style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#12211F;max-width:560px;margin:0 auto;text-align:right">
  <div style="font-size:13px;color:#5F746D">${esc(date)}</div>
  <h1 style="font-size:22px;margin:4px 0 2px">הזמנה אוטומטית · ${run.item_count} פריטים</h1>
  <div style="font-size:17px;font-weight:bold;color:${run.status === 'failed' ? '#B2503A' : '#3E7A52'}">${esc(headline)}</div>
  ${run.error ? `<div style="font-size:14px;color:#B2503A;margin-top:4px">${esc(run.error)}</div>` : ''}
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin-top:16px;font-size:14px">
    <tr style="color:#5F746D"><td style="${td}">ספק</td><td style="${td}">בעגלה</td><td style="${td}">חסרים</td><td style="${td}">סכום</td><td style="${td}">משלוח / איסוף</td><td style="${td}">סה"כ</td></tr>
    ${providers.map(p => `<tr style="${best && p.provider === best.provider ? 'font-weight:bold;color:#A8740A' : ''}">
      <td style="${td}">${esc(providerName(p.provider))}${p.status !== 'done' ? ` <span style="font-weight:normal;color:#5F746D">(${esc(PROVIDER_STATUS[p.status] || p.status)})</span>` : ''}</td>
      <td style="${td}">${p.status === 'done' ? p.matched_count : '—'}</td>
      <td style="${td}">${p.status === 'done' ? p.gap_count : '—'}</td>
      <td style="${td}">${money(p.subtotal)}</td><td style="${td}">${fulfillment(p.provider) === 'pickup' && p.delivery_fee != null ? 'איסוף ' : ''}${esc(feeText(p))}</td><td style="${td}">${money(p.total)}</td>
    </tr>`).join('')}
  </table>
  ${providers.map(p => `
  <h2 style="font-size:15px;margin:22px 0 4px;color:#5F746D;border-bottom:1px solid #D5E0DA;padding-bottom:4px">${esc(providerName(p.provider))}${esc(branchText(p))}</h2>
  ${p.status !== 'done' ? `<div style="font-size:14px;color:#B2503A">${esc(PROVIDER_STATUS[p.status] || p.status)}${p.error ? ' — ' + esc(p.error) : ''}</div>` : `
  ${gapsOf(p.provider).length ? `<div style="font-size:14px;color:#A8740A;margin:4px 0 8px">${gapsOf(p.provider).map(i => `✗ ${esc(i.item_name)} — ${esc(ITEM_STATUS[i.status] || i.status)}`).join('<br>')}</div>` : ''}
  <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;font-size:14px">
    ${linesOf(p.provider).map(i => `<tr>
      <td style="${td}">${esc(i.item_name)}<div style="font-size:12px;color:#5F746D">${esc(i.product_name || '')}${i.note ? ' · ' + esc(i.note) : ''}</div></td>
      <td style="${td}white-space:nowrap;text-align:left">${esc(qtyText(i))}</td>
      <td style="${td}white-space:nowrap;text-align:left">${money(i.line_total)}</td>
    </tr>`).join('')}
  </table>
  ${p.cart_url ? `<p><a href="${esc(p.cart_url)}" style="display:inline-block;padding:10px 18px;border-radius:9px;background:#E8B33C;color:#1A1204;font-weight:bold;text-decoration:none">${esc(cartLabel(p))}</a></p>` : ''}`}`).join('')}
  ${link ? `<p style="margin-top:24px"><a href="${esc(link)}" style="display:inline-block;padding:11px 20px;border-radius:9px;border:1px solid #2C4340;color:#12211F;font-weight:bold;text-decoration:none">לפרטי ההזמנה באפליקציה</a></p>` : ''}
</div>`;

  return { subject, text, html };
}

export const sendReport = detail => sendMail(composeReport(detail));
