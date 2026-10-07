# Inline item editing, sign-out at the top, collapsible chains in a run

**Goal:** three UI changes asked for by the household on 2026-09-30.

## Design

- **Sign-out.** A small outlined "יציאה מהחשבון" button sits on the header's first line, opposite
  the date, on every tab (it used to be reachable only inside edit mode).
- **Inline editing.** The global edit mode (`editing`, "עריכת הרשימה, הספים והבייסליין") is gone.
  Each row of the daily / weekly lists has a pencil (✎); pressing it opens that row in place
  (`editId`, one row at a time) with the category, threshold/baseline steppers, unit weight and
  delete — the same controls edit mode had. The pencil again closes it. A refused edit's message
  shows inside the open row. The search box and the quantity steppers stay usable meanwhile.
- **Adding.** "+ הוספת פריט" at the bottom of the list (`adding`) opens the add form there, with
  "סגירת ההוספה" and the reset-to-seed button under it (reset used to live in edit mode).
- **Run view.** Chains are listed cheapest first (priced ones by total, then the rest). Each chain
  header toggles its block (`+` / `−`, also Enter/Space); a collapsed header shows the total, or the
  status while not priced. On opening a run every chain is collapsed (at first
  only the cheapest was expanded; the household asked for all collapsed); the household's toggles (`provOpen`) hold until another run is opened.

No server change; `index.html` only.

## Follow-ups (same day)

- The run view drops the "N פריטים · who started it" line under the run's title.
- The orders tab no longer shows the "without an account the cart is built as a guest" notice.
- **A finished run is open until it is ordered.** Building the carts does not place the order, so
  a run whose status is `done` shows "פתוחה"; after the household places the order on the chain's
  site they press "הוזמנה ✓" and it shows "הושלמה". Migration `0008_run_ordered.sql` adds
  `order_runs.ordered_at` / `ordered_by`; `markOrdered(runId, {ordered, by})` in lib/ordering/run.js
  (only a `done` run), `POST /api/order {action:'ordered', id, ordered}` (false takes the mark back,
  offered as "ביטול הסימון"). The runner's own `status` values are unchanged.
- A chain's cart lines are a grid: item (+ product) · quantity · unit price (per kg under it) · line
  total, under a header row. "→ לכל ההזמנות" moved to the top of the run view.
