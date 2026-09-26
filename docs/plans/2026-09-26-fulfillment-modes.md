# Fulfillment modes: pick-up and in-store chains

Not every chain delivers. Yochananof only hands orders over at a branch (pick-up);
Osher Ad has no online orders and no delivery at all. Until now the app and the
report labelled every chain's fee "משלוח" and offered Osher Ad's store list as a
cart "to approve the order".

## Design

- A provider may declare `fulfillment`: `'delivery'` (default), `'pickup'`, `'store'`.
  `validateProvider` rejects anything else; `fulfillmentOf(p)` reads it;
  `providerSummary` sends it to the app.
- Yochananof: `'pickup'`. Osher Ad: `'store'`. Keshet Teamim stays `'delivery'`
  (its shop delivers; guest mode is only priced from the files).
- Report (`lib/ordering/report.js`) and the run page (`index.html`):
  - fee row / column: "משלוח" for delivery, "איסוף" for pick-up, "אין משלוח" for in-store;
  - branch: "איסוף מ<branch>" / "בסניף <branch>";
  - cheapest headline notes "(איסוף עצמי)" / "(קנייה בסניף)";
  - Osher Ad's link reads "לסניפים של אושר עד" instead of "לעגלה … לאישור ההזמנה".
- Order totals are unchanged: an in-store chain's total is its shelf prices
  (no fee), a pick-up chain's total includes the pick-up fee.

## Tests

`test/providers.test.js` (flags per chain, validation), `test/report.test.js`
(labels for pick-up and in-store).
