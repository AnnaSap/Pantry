# Quantity-based inventory (updated plan)

> Status: implemented on branch `quantity-based-inventory` (off `auto-ordering`), 2026-09-26; all
> three decisions below were confirmed and taken as recommended.
> Supersedes an older plan written before the "stock per item" work landed; this one
> starts from what the code does today.

## Context

The old plan asked to move the pantry from a binary in-stock/missing flag to counted units
with a computed shopping cart. Much of it has since landed (PR #5 "Track stock per item"),
so the remaining work is smaller and more specific than the old text suggests.

**Already true today** (`api/state.js`, `index.html`, `db/migrations/0001_baseline.sql`):

| Old plan item | Today |
| --- | --- |
| quantity / threshold / baseline / unit per item | `qty`, `min_qty`, `baseline_qty`, `unit` columns; steppers in the app |
| item enters the cart when quantity < threshold, leaves when back at it | the `qty` action sets `missing = qty < min_qty` on every count |
| cart quantity = baseline − quantity | `buyText` in the app and the digest: `max(1, baseline − qty)` |
| baseline ≥ threshold | enforced by **clamping** in `bump`: raising the threshold drags the baseline up, lowering the baseline stops at the threshold |
| editing threshold/baseline never touches quantity | true (`bump` writes only `min_qty`/`baseline_qty`) |

**Still binary underneath, and the gaps the plan closes:**

1. `items.missing` is a **stored** column. Counting keeps it in sync, but tapping an item's name
   still flips it by hand ("we have enough, buy more anyway"), and every consumer reads the
   column: the cart tab (`missingAll`), the nav badge, the check-list headers, the "חוסרים
   קודם" sort, the digest emails (`api/digest.js` selects and filters on it), the weekly cron,
   and the ordering runner (`orderList` in `lib/pantry.js`).
2. Buying is all-or-nothing: `bought` sets `qty = max(qty, baseline)`, `boughtAll` does it for
   every missing item. There is no "how many were bought" input, so a partial purchase can't be
   recorded except by tapping − afterwards.
3. The baseline/threshold rule is enforced by silently adjusting the other value, not by
   rejecting the edit with a message.
4. None of this is covered by tests: `api/state.js` is only reachable through a signed-in
   request, and the quantity rules live inline in its switch statement.

## Decisions to confirm (recommendation first)

1. **Drop the hand mark.** The plan says "missing" is always derived, so tapping a name no
   longer flips anything. The way to say "buy more anyway" becomes counting what's really
   there (tap − until it's under the threshold) or lowering the baseline/threshold — which is
   the whole point of counting. Migration: an item that is hand-marked today (`missing` true
   but `qty ≥ min_qty`) is set to `qty = min_qty − 1` so it stays on the list, exactly what
   migration 0001 did for the same case. Alternative: keep an explicit "extra" flag; not
   recommended, it reintroduces the binary state the plan removes.
2. **Reject instead of clamp.** Per the plan, a threshold above the baseline or a baseline
   below the threshold is refused with a message. With steppers this means the + on the
   threshold is refused when it would pass the baseline (today it drags the baseline up), and
   the − on the baseline is refused at the threshold (today it stops). The server answers 400
   with a Hebrew message; the app shows it inline and disables the button at the bound.
   Alternative: keep dragging the baseline up on threshold +; it is friendlier but is not what
   the plan asks for.
3. **Where "bought" lives.** Per item: tapping a cart row opens an inline "כמה קנית?" number
   field prefilled with the required amount, confirm applies `qty += amount`. Bulk: "סיימתי את
   הקנייה" turns the cart into a form with every row's field prefilled, one confirm applies all
   in a single transaction. Amount 0 is allowed (nothing bought); an amount above the required
   one is allowed (stock may exceed the baseline, as it can today via +).

## Data model and migration (`db/migrations/0005_derived_missing.sql`)

- Convert hand marks: `update items set qty = greatest(min_qty − 1, 0) where missing and qty >= min_qty`.
- `alter table items drop column if exists missing`.
- Constraints that make the invariants the database's job (all data already satisfies them):
  `check (min_qty >= 1)`, `check (baseline_qty >= min_qty)`, `check (qty >= 0)`.
- Idempotent and self-recording like the others. Earlier migrations that mention `missing`
  (0001, 0002) run before it on a fresh install, so the column exists when they need it.
- `provider_products`, `order_*` tables: unchanged. The ordering snapshot already copies
  quantities, and `orderList` only needs its `missing` reads replaced.

Derived definitions, used everywhere:
- missing: `qty < min_qty`
- cart quantity: `baseline_qty − qty` (≥ 1 whenever the item is in the cart, by the constraint)
- under baseline (rides along on an order): `qty < baseline_qty`

## Server

Move the quantity rules out of the request handler into `lib/inventory.js`, plain functions
over an injected `sql` (same pattern as `lib/ordering/run.js`), so they can be tested against
a real database:

- `readItems(sql)` — the state as today, with `missing` **computed** in SQL
  (`qty < min_qty as missing`) so the client keeps receiving the field it renders.
- `count(sql, id, delta)` — the − / + stepper (today's `qty`), clamped at 0.
- `purchase(sql, id, amount)` — `qty = qty + amount`, integer ≥ 0, else 400.
- `purchaseMany(sql, [{id, amount}])` — the bulk form, one transaction; an unknown id or a bad
  amount rejects the whole batch.
- `setThreshold(sql, id, value)` / `setBaseline(sql, id, value)` — absolute values (the steppers
  send `current ± 1`), refused with `{code: 'baseline_below_threshold'}` and a Hebrew message
  when the invariant would break; quantity untouched.
- `cartOf(items)` / `isMissing(item)` — pure helpers shared by the digest and the runner.

`api/state.js` actions after the change: `qty`, `bought {id, amount}`, `boughtAll {items:
[{id, amount}]}`, `setMin {id, value}`, `setBaseline {id, value}` (replacing `bump`), `add`,
`setCategory`, `setWeight`, `drop`, `reset`. `toggle` is removed. The 400 body carries
`{error, message}` like `api/order.js` does, so the app can show the message.

Other readers of the flag switch to the derived form: `api/digest.js` (select `qty < min_qty
as missing`, and `where qty < min_qty` for the cart level), `shoppingList`/`orderList` in
`lib/pantry.js`.

## App (`index.html`)

- Replace every `i.missing` read with `isMissing(i)` (`i.qty < i.min`); `missingAll`, the nav
  badge, headers, the "חוסרים קודם" sort and the check-list rows keep working unchanged.
- Check lists: the row no longer toggles on tap (the dot stays as the visual state); the
  stepper is the only way to change stock. Optimistic update for `qty` stays as is.
- Cart tab:
  - each row shows the required amount and, on tap, an inline number field ("כמה קנית?",
    prefilled, min 0) with a confirm; `bought` sends `{id, amount}`, optimistic `qty += amount`;
    the row disappears when `qty ≥ min`, or stays with the new required amount.
  - "סיימתי את הקנייה" opens the bulk form: every cart row with its prefilled field, one
    "אישור" button, one `boughtAll` request with all amounts (unedited fields send their
    default). Optimistic update applies all amounts.
- Edit mode: the two steppers send absolute values; a refused edit shows the server's message
  under the row (`.notice`) and the offending button is disabled while at the bound.
- The hint text that explains the hand mark goes; the README paragraph that describes it too.

## Email and ordering

- Digest (`api/digest.js`): derived `missing`; text unchanged otherwise.
- Ordering runner: `orderList` uses `qty < min_qty`; nothing else changes. Follow-up idea, not
  in this plan: when an online order arrives, "התקבל" on the run could feed the ordered
  quantities into `purchaseMany`.

## Tests (`test/inventory.test.js`, DB-backed like `run.test.js`)

One test per acceptance line of the plan, plus the migration:

| Acceptance | Test |
| --- | --- |
| reducing quantity below threshold → in cart with baseline − quantity | `count` −1 across the threshold; `cartOf` shows `baseline − qty` |
| increasing quantity while in cart → required amount drops, or leaves the cart | `count` +1 twice; second crosses the threshold |
| partial purchase per item → stays in cart, required amount updated | `purchase(id, 1)` on an item 3 under its threshold |
| full purchase per item → leaves the cart | `purchase(id, required)` reaches the baseline |
| bought everything, defaults → all rise to baseline, cart empties | `purchaseMany` with each row's `baseline − qty` |
| bought everything, one field edited → that item by its value, others default | `purchaseMany` with one smaller amount; that item stays in the cart |
| baseline below threshold rejected | `setBaseline` below `min_qty` → 400 code; `setThreshold` above baseline → 400 |
| editing threshold/baseline doesn't touch quantity | assert `qty` unchanged after both edits |
| migration | seed old rows incl. a hand-marked one, apply 0005: column gone, hand mark converted, constraints present, the constraint refuses a bad row |

Plus `digest` and `orderList` reading the derived flag (extend `run.test.js`'s seed to stop
writing `missing`).

## Implementation order

1. `0005_derived_missing.sql` + migration test.
2. `lib/inventory.js` with tests (the whole acceptance table) against the test database.
3. `api/state.js` rewired to `lib/inventory.js`; `api/digest.js` and `lib/pantry.js` derived
   reads; `run.test.js` seed updated.
4. `index.html`: derived helper, cart purchase flows, absolute steppers with refusal messages,
   remove the tap toggle.
5. README ("Baseline, threshold and what's on the shelf" section, purchase flow), CLAUDE.md
   (items: derived missing, constraints), this plan's status line.

## Verification

- `npm test` (with `TEST_POSTGRES_URL`): the acceptance table above passes; 0005 applies twice.
- In the app: count an item under its threshold → it's in the cart with `baseline − qty`;
  tap it, buy 1 → still there with one less; buy the rest → gone. "סיימתי את הקנייה" with
  defaults → cart empty, every item at its baseline; with one field lowered → that item stays.
  Raise a threshold past its baseline → refused with the message; lower a baseline under the
  threshold → refused; quantities unchanged after both.
- Digest button on the cart tab lists exactly the derived cart; the ordering tab's counts match.
- An existing install: run the migration on a copy first and check hand-marked items came
  through as one under their threshold.

## Risks

- Removing the hand mark changes a habit ("tap the name to add it"). The README and a one-line
  note in the app on first load after the change should say: count with − and +.
- Rejecting instead of clamping makes raising a threshold a two-step edit (baseline first).
  If that proves annoying, decision 2's alternative is a one-line change on the server.
- `boughtAll` sends every amount; two people confirming at once both add — the second
  confirmation over-counts. Mitigation: the form is built from the state at open time and
  the server ignores rows whose item is no longer in the cart (qty ≥ min) unless the amount
  was edited by hand (flag `edited: true` per row).

## Follow-up (same day): search and quick consume

Implemented after the main change, on the same branch. The check lists get a search box that
filters both lists as you type (each row keeps its stepper), and Enter on a line such as
`2 עגבניות, בצל, ביצים 3` takes those amounts off in one transaction, never under zero, with an
undo. Parsing and name matching are server-side (`lib/consume.js`, tested) so the client stays
a filter; the server answers with the fresh state plus what it took off and what it didn't
find. Meals (saved lines) and a consumption log were discussed and left for later.
