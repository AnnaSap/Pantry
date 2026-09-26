import { test } from 'node:test';
import assert from 'node:assert/strict';
import { composeReport, money, ITEM_STATUS } from '../../lib/ordering/report.js';

const detail = {
  run: { id: 'r1', status: 'done', started_at: '2026-09-26T08:00:00Z', item_count: 3, best_provider: 'tivtaam', error: null },
  providers: [
    { provider: 'tivtaam', status: 'done', branch: 'רמת החייל', matched_count: 2, gap_count: 1, subtotal: 30, delivery_fee: 25, total: 55, cart_url: 'https://www.tivtaam.co.il/cart' },
    { provider: 'ramilevy', status: 'skipped', error: 'דורש אימות SMS', matched_count: 0, gap_count: 0, subtotal: null, delivery_fee: null, total: null },
  ],
  items: [
    { provider: 'tivtaam', item_id: 'a', item_name: 'חלב', status: 'matched', product_name: 'חלב 3% תנובה', sold_by: 'unit', qty: 2, unit_price: 7, line_total: 14, note: null },
    { provider: 'tivtaam', item_id: 'b', item_name: 'עגבניות', status: 'matched', product_name: 'עגבניות', sold_by: 'weight', qty: 0.4, unit_price: 8.9, line_total: 3.56, note: '3 יח׳ × 130 ג׳ ≈ 0.4 ק"ג' },
    { provider: 'tivtaam', item_id: 'c', item_name: 'קפה', status: 'unpinned', product_name: null, sold_by: 'unit', qty: null, line_total: null },
  ],
};

test('composeReport names the cheapest provider, lists lines and gaps, links the cart and the run', () => {
  const m = composeReport(detail, { base: 'https://pantry.example/' });
  assert.equal(m.subject, 'הזמנה אוטומטית · 3 פריטים · הכי זול: טיב טעם · ₪55.00');
  assert.match(m.text, /טיב טעם: העגלה מוכנה · רמת החייל/);
  assert.match(m.text, /2 מתוך 3 בעגלה · סכום ₪30.00 · משלוח ₪25.00 · סה"כ ₪55.00/);
  assert.match(m.text, /☐ עגבניות → עגבניות · 0.4 ק"ג · ₪3.56/);
  assert.match(m.text, /✗ קפה — לא נבחר מוצר/);
  assert.match(m.text, /רמי לוי: דולג/);
  assert.match(m.text, /https:\/\/pantry.example\/#orders\/r1/);
  assert.match(m.html, /dir="rtl"/);
  assert.match(m.html, /href="https:\/\/www.tivtaam.co.il\/cart"/);
  assert.match(m.html, /3 יח׳ × 130 ג׳ ≈ 0.4 ק&quot;ג/);
  assert.doesNotMatch(m.html, /<script/);
});

test('composeReport on a failed run says so and still links the app', () => {
  const failed = { ...detail, run: { ...detail.run, status: 'failed', best_provider: null, error: 'אף ספק לא הצליח' },
    providers: [{ provider: 'tivtaam', status: 'failed', error: 'ההתחברות נדחתה', matched_count: 0, gap_count: 0 }], items: [] };
  const m = composeReport(failed, { base: '' });
  assert.match(m.subject, /נכשלה/);
  assert.match(m.text, /טיב טעם: נכשל/);
  assert.match(m.text, /ההתחברות נדחתה/);
  assert.doesNotMatch(m.text, /#orders/);
});

test('money and status texts', () => {
  assert.equal(money(3.5), '₪3.50');
  assert.equal(money(null), '—');
  assert.equal(ITEM_STATUS.needs_weight, 'חסר משקל ליחידה');
});

test('composeReport says pick-up for Yochananof and in-store for Osher Ad', () => {
  const d = {
    run: { id: 'r2', status: 'done', started_at: '2026-09-26T08:00:00Z', item_count: 1, best_provider: 'osherad', error: null },
    providers: [
      { provider: 'osherad', status: 'done', branch: 'בני ברק', matched_count: 1, gap_count: 0, subtotal: 40, delivery_fee: null, total: 40, cart_url: 'https://osherad.co.il/stores/' },
      { provider: 'yochananof', status: 'done', branch: 'תל אביב יד אליהו', matched_count: 1, gap_count: 0, subtotal: 42, delivery_fee: 15, total: 57, cart_url: 'https://yochananof.co.il/checkout' },
    ],
    items: [],
  };
  const m = composeReport(d, { base: '' });
  assert.match(m.subject, /הכי זול: אושר עד \(קנייה בסניף\) · ₪40.00/);
  assert.match(m.text, /אושר עד: העגלה מוכנה · בסניף בני ברק/);
  assert.match(m.text, /סכום ₪40.00 · אין משלוח · סה"כ ₪40.00/);
  assert.match(m.text, /סניפים: https:\/\/osherad.co.il\/stores\//);
  assert.match(m.text, /יוחננוף: העגלה מוכנה · איסוף מתל אביב יד אליהו/);
  assert.match(m.text, /סכום ₪42.00 · איסוף ₪15.00 · סה"כ ₪57.00/);
  assert.match(m.html, /לסניפים של אושר עד/);
  assert.match(m.html, /לעגלה ביוחננוף — לאישור ההזמנה/);
});
