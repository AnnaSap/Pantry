// The ordering runner: turns the shopping list into one online cart per
// provider and records everything in order_runs / order_run_providers /
// order_run_items. Pure orchestration — every provider-specific call lives in
// lib/providers/*, every SQL statement here.
//
// It is built with createRunner({ sql, … }) so tests can hand it a test
// database and fake providers, and so the same code runs on Vercel
// (api/order.js, under waitUntil with a 300 s cap) and off it
// (scripts/order.js run <id>). `browser` (lib/ordering/browser.js createBrowser, CLI
// only) builds the chains whose runner is 'browser': their calls go through
// a page on the chain's site and the session is the one the page holds.

import { uid } from '../core/db.js';
import { orderList } from '../inventory/lists.js';
import { PROVIDERS, credsFor, runnerFor, isEnabled, withMode, withFetch } from '../providers/index.js';
import { deliveryAddress } from '../core/delivery.js';
import { toKg, kgNote } from '../inventory/weights.js';
import { toPacks, packNote } from '../inventory/packs.js';
import { sendReport } from './report.js';
import { autoPin } from './pick.js';
import { waitForCode, otpConfigured } from './otp.js';

export const TERMINAL = ['done', 'failed', 'skipped'];
export const STALE_MINUTES = 3;
const WAITING = 'ממתין להמשך';

const NUMERIC = ['subtotal', 'delivery_fee', 'discount', 'total', 'min_order', 'unit_price', 'qty', 'line_total'];
// postgres.js hands numeric columns back as strings; the app wants numbers.
export const num = row => {
  const o = { ...row };
  for (const k of NUMERIC) if (k in o && o[k] !== null && o[k] !== undefined) o[k] = Number(o[k]);
  return o;
};

const short = e => String(e?.message || e).slice(0, 500);

export function createRunner({
  sql, providers = PROVIDERS, env = process.env, report = sendReport, log = console,
  deadline = () => null, minRemainingMs = 30_000, browser = null,
}) {
  const setProvider = (runId, provider, fields) =>
    sql`update order_run_providers set ${sql(fields)} where run_id = ${runId} and provider = ${provider}`;
  const heartbeat = runId => sql`update order_runs set heartbeat_at = now() where id = ${runId}`;

  // A run whose heartbeat stopped (the function was cut off at its time limit,
  // or crashed) is marked stale so the app can offer to continue it.
  async function sweepStale() {
    await sql`update order_runs set status = 'stale', error = coalesce(error, 'הריצה נעצרה באמצע — אפשר להמשיך אותה')
              where status = 'running' and heartbeat_at < now() - make_interval(mins => ${STALE_MINUTES})`;
  }

  async function startRun({ startedBy = '' } = {}) {
    await sweepStale();
    if (!deliveryAddress(env)) return { status: 503, error: 'no_address' };
    const enabled = Object.values(providers).filter(p => isEnabled(p, env));
    if (!enabled.length) return { status: 503, error: 'no_providers' };
    const list = await orderList(sql);
    if (!list.length) return { status: 400, error: 'empty' };

    const id = uid();
    try {
      await sql.begin(async tx => {
        await tx`insert into order_runs (id, started_by, item_count, snapshot)
                 values (${id}, ${startedBy}, ${list.length}, ${JSON.stringify(list)}::jsonb)`;
        for (const p of enabled) {
          await tx`insert into order_run_providers (run_id, provider, runner) values (${id}, ${p.id}, ${runnerFor(p, env)})`;
        }
      });
    } catch (e) {
      if (e.code !== '23505') throw e;
      const [active] = await sql`select id from order_runs where status = 'running' limit 1`;
      return { status: 409, error: 'running', id: active?.id || null };
    }
    return { id };
  }

  async function cancelled(runId) {
    const [r] = await sql`select status from order_runs where id = ${runId}`;
    return !r || r.status === 'failed';
  }

  // Picks up every provider row this runner is responsible for and isn't
  // finished, in order. Safe to call again on a stale run: providers left
  // mid-way start over from login, and setCart replaces the online cart.
  async function continueRun(runId, { runner = 'vercel' } = {}) {
    const [run] = await sql`select * from order_runs where id = ${runId}`;
    if (!run || !['running', 'stale'].includes(run.status)) return { ok: false, reason: run ? run.status : 'missing' };
    try {
      await sql`update order_runs set status = 'running', error = null, heartbeat_at = now() where id = ${runId}`;
    } catch (e) {
      // A stale run can't be picked up while a newer run is going (one at a time).
      if (e.code === '23505') return { ok: false, reason: 'another_running' };
      throw e;
    }

    const rows = await sql`select provider from order_run_providers
                           where run_id = ${runId} and runner = ${runner} and status not in ('done', 'failed', 'skipped')
                           order by provider`;
    for (const { provider } of rows) {
      const left = deadline();
      if (left != null && left - Date.now() < minRemainingMs) {
        await setProvider(runId, provider, { step: WAITING });
        return { ok: true, waiting: true };
      }
      if (await cancelled(runId)) break;
      await runProvider(run, provider, runner);
    }
    return { ok: true, finished: await finalizeRun(runId) };
  }

  async function runProvider(run, providerId, runner = 'vercel') {
    const runId = run.id;
    let p = withMode(providers[providerId], env);
    const mark = async (status, step, extra = {}) => {
      await setProvider(runId, providerId, { status, step, ...extra });
      await heartbeat(runId);
    };
    try {
      if (!p) throw new Error(`ספק לא מוכר: ${providerId}`);
      await mark('login', 'מתחבר…', { started_at: new Date(), error: null, progress: 0 });

      const address = deliveryAddress(env);
      let fallbackNote = '';
      if (runner === 'browser') try {
        if (!browser) throw new Error('הספק מוגדר להרצה מהדפדפן — מריצים אותו עם npm run order במחשב שבו מחוברים לאתר');
        const b = await browser.open(p);
        // The chain's tab closes once its cart is built (or it failed).
        try {
          p = withFetch(p, b.fetchFn);
          const delivery = await p.resolveDelivery(address);
          await mark('login', 'בודק התחברות בדפדפן…');
          // The household may be signing in right now: keep the run alive meanwhile.
          const beat = setInterval(() => heartbeat(runId).catch(() => {}), 60_000);
          let session;
          try { session = await b.session(delivery); } finally { clearInterval(beat); }
          if (!session) {
            await mark('skipped', '', { error: `לא מחוברים ל${p.name} בדפדפן — התחברו באתר בחלון שנפתח והריצו שוב`, finished_at: new Date(), branch: delivery?.branchName || null });
            return;
          }
          return await buildCart(run, providerId, p, delivery, session, mark);
        } finally {
          await b.close?.();
        }
      } catch (e) {
        // The site's bot protection turned the household's browser away too
        // (Cloudflare blocks automated Chrome on some shops). A chain with a
        // guest mode is priced from it instead (Victory, Keshet Teamim: the
        // price files), and the report says why it is not the household's cart.
        const base = providers[providerId];
        if (e.code !== 'blocked' || base?.guest !== true) throw e;
        p = typeof base.forMode === 'function' ? base.forMode('guest') : base;
        fallbackNote = 'האתר חסם את הדפדפן (הגנה מבוטים) — המחירים מהקבצים שהרשת מפרסמת, לא מהעגלה שלכם';
      }
      const delivery = await p.resolveDelivery(address);
      // A chain that signs in with an SMS code asks the phone's relay for it
      // (lib/ordering/otp.js); the wait keeps the run's heartbeat alive.
      const otp = {
        configured: otpConfigured(env),
        wait: async (since = new Date()) => {
          await mark('login', 'ממתין לקוד מה-SMS…');
          return waitForCode(sql, { provider: providerId, since, onTick: () => heartbeat(runId) });
        },
      };
      // A sign-in the server cannot finish (SMS code that never came, a
      // captcha, an expired hand-over token) is not the end: a chain with a
      // guest mode prices the list anyway and the report says why it is not
      // the household's cart. Without a guest mode the chain is skipped.
      const SOFT = ['needs_2fa', 'not_implemented', 'captcha', 'token_expired'];
      let session;
      if (fallbackNote) {
        session = await p.login({ user: '', pass: '', phone: '', token: '' }, delivery, { otp });
        session.note = [fallbackNote, session.note].filter(Boolean).join(' · ');
        return await buildCart(run, providerId, p, delivery, session, mark);
      }
      try {
        session = await p.login(credsFor(p, env), delivery, { otp });
      } catch (e) {
        if (!SOFT.includes(e.code)) throw e;
        if (p.guest !== true) {
          await mark('skipped', '', { error: short(e), finished_at: new Date(), branch: delivery?.branchName || null });
          return;
        }
        session = await p.login({ user: '', pass: '', phone: '', token: '' }, delivery, { otp });
        session.note = ['ההתחברות לחשבון לא הושלמה: ' + short(e).slice(0, 200), session.note].filter(Boolean).join(' · ');
      }
      await buildCart(run, providerId, p, delivery, session, mark);
    } catch (e) {
      log.error(`order run ${runId} / ${providerId}:`, e);
      // The generic "blocked" text says to run from home; this already is.
      if (runner === 'browser' && browser?.explain) e = new Error(browser.explain(e, p || { id: providerId }));
      await setProvider(runId, providerId, { status: 'failed', step: '', error: short(e), finished_at: new Date() });
      await heartbeat(runId);
    }
  }

  // From a session to a priced cart and its rows. Errors go to runProvider.
  async function buildCart(run, providerId, p, delivery, session, mark) {
    const runId = run.id;
    await mark('cart', 'בונה עגלה…', { branch: delivery?.branchName || session.branchName || null });

    const snapshot = Array.isArray(run.snapshot) ? run.snapshot : JSON.parse(run.snapshot || '[]');
    const ids = snapshot.map(i => i.item_id);
    const pins = ids.length
      ? await sql`select * from provider_products where provider = ${providerId} and item_id in ${sql(ids)}`
      : [];
    const pinById = new Map(pins.map(r => [r.item_id, r]));

    // ORDER_AUTO_PICK=0 keeps runs to hand-pinned products only.
    const autoPick = (env.ORDER_AUTO_PICK || '').trim() !== '0';
    const items = [], lines = [];
    let done = 0;
    for (const it of snapshot) {
      const base = { run_id: runId, provider: providerId, item_id: it.item_id, item_name: it.name, wanted_qty: it.qty,
                     product_id: null, product_name: null, sold_by: 'unit', qty: null, unit_price: null, line_total: null, note: null };
      let pin = pinById.get(it.item_id);
      let autoNote = it.topup ? 'השלמה לבייסליין' : '';
      // No pin, or an automatic one: search again and take the cheapest fit.
      if (autoPick && (!pin || pin.auto)) {
        try {
          const picked = await autoPin(sql, p, it, delivery);
          if (picked) {
            pin = picked;
            if (picked.unit_weight_g) it.unit_weight_g = picked.unit_weight_g;
            autoNote = [autoNote, `נבחר אוטומטית: הזול מבין ${picked.considered}`].filter(Boolean).join(' · ');
          } else if (!pin) {
            items.push({ ...base, status: 'not_found', note: 'לא נמצא מוצר מתאים בחיפוש' });
            continue;
          }
        } catch (e) {
          if (!pin) { items.push({ ...base, status: 'error', note: 'החיפוש נכשל: ' + short(e).slice(0, 120) }); continue; }
        }
        if (++done % 5 === 0) await mark('cart', `מחפש מוצרים… ${done}/${snapshot.length}`, { progress: done });
      }
      if (!pin) { items.push({ ...base, status: 'unpinned' }); continue; }
      const row = { ...base, product_id: pin.product_id, product_name: pin.product_name, sold_by: pin.sold_by, unit_price: pin.unit_price, note: autoNote || null };
      if (pin.sold_by === 'weight') {
        const g = Number(it.unit_weight_g);
        if (!(g > 0)) { items.push({ ...row, status: 'needs_weight' }); continue; }
        const kg = toKg(it.qty, g, Number(pin.weight_step_kg) || 0.1);
        lines.push({ itemId: it.item_id, productId: pin.product_id, name: pin.product_name, qty: kg, soldBy: 'weight', meta: pin.meta || {} });
        items.push({ ...row, status: 'matched', qty: kg, note: [autoNote, kgNote(it.qty, g, kg)].filter(Boolean).join(' · ') });
      } else {
        // Eggs are counted one by one but sold by the tray: order whole packs.
        const size = Number(it.pack_size) || null;
        const qty = toPacks(it.qty, size);
        lines.push({ itemId: it.item_id, productId: pin.product_id, name: pin.product_name, qty, soldBy: 'unit', meta: pin.meta || {} });
        items.push({ ...row, status: 'matched', qty, note: size > 1 ? [autoNote, packNote(it.qty, size, qty)].filter(Boolean).join(' · ') : row.note });
      }
    }
    await mark('cart', `מוסיף ${lines.length} פריטים לעגלה…`, { progress: items.length });

    const cart = lines.length ? await p.setCart(session, lines) : { lines: [], subtotal: 0, cartUrl: p.cartUrl(session) };
    await mark('pricing', 'מתמחר…');

    const byProduct = new Map((cart.lines || []).map(l => [String(l.productId), l]));
    for (const it of items) {
      if (it.status !== 'matched') continue;
      const cl = byProduct.get(String(it.product_id));
      if (!cl) { it.status = 'not_found'; it.note = [it.note, 'המוצר לא נכנס לעגלה'].filter(Boolean).join(' · '); continue; }
      if (cl.inStock === false) { it.status = 'out_of_stock'; if (cl.note) it.note = [it.note, cl.note].filter(Boolean).join(' · '); continue; }
      if (cl.unitPrice != null) it.unit_price = cl.unitPrice;
      if (cl.qty != null) it.qty = cl.qty;
      it.line_total = cl.lineTotal ?? (it.unit_price != null && it.qty != null ? Math.round(it.unit_price * it.qty * 100) / 100 : null);
      if (cl.note) it.note = [it.note, cl.note].filter(Boolean).join(' · ');
    }

    await sql.begin(async tx => {
      await tx`delete from order_run_items where run_id = ${runId} and provider = ${providerId}`;
      if (items.length) {
        await tx`insert into order_run_items ${tx(items, 'run_id', 'provider', 'item_id', 'item_name', 'wanted_qty', 'status',
                                                    'product_id', 'product_name', 'sold_by', 'qty', 'unit_price', 'line_total', 'note')}`;
      }
    });

    const matched = items.filter(i => i.status === 'matched');
    const subtotal = cart.subtotal ?? matched.reduce((s, i) => s + (i.line_total || 0), 0);
    const fee = cart.deliveryFee ?? delivery?.deliveryFee ?? null;
    const discount = cart.discount ?? null;
    const total = cart.total ?? (subtotal != null ? Math.round((subtotal + (fee || 0) - (discount || 0)) * 100) / 100 : null);
    await sql`update order_run_providers set
                status = 'done', step = '', finished_at = now(), progress = ${items.length},
                cart_id = ${cart.cartId || null}, cart_url = ${cart.cartUrl || p.cartUrl(session)},
                matched_count = ${matched.length}, gap_count = ${items.length - matched.length},
                subtotal = ${subtotal}, delivery_fee = ${fee}, discount = ${discount}, total = ${total},
                min_order = ${cart.minOrder ?? delivery?.minOrder ?? null},
                raw = ${JSON.stringify(cart.raw ?? null)}::jsonb,
                error = ${[delivery?.note, session?.note, cart?.note].filter(Boolean).join(' · ') || null}
              where run_id = ${runId} and provider = ${providerId}`;
    await heartbeat(runId);
  }

  // Closes the run once every provider is terminal, and sends the report once.
  async function finalizeRun(runId) {
    const rows = await sql`select provider, status, total from order_run_providers where run_id = ${runId}`;
    if (!rows.length || rows.some(r => !TERMINAL.includes(r.status))) return false;
    const done = rows.filter(r => r.status === 'done' && r.total != null).sort((a, b) => Number(a.total) - Number(b.total));
    const status = rows.some(r => r.status === 'done') ? 'done' : 'failed';
    await sql`update order_runs set status = ${status}, best_provider = ${done[0]?.provider ?? null}, finished_at = now(),
                error = case when ${status} = 'failed' then coalesce(error, 'אף ספק לא הצליח לבנות עגלה') else error end
              where id = ${runId} and status in ('running', 'stale')`;
    const claimed = await sql`update order_runs set emailed_at = now() where id = ${runId} and emailed_at is null returning id`;
    if (claimed.length) {
      try {
        const sent = await report(await getRun(runId));
        if (sent && sent.ok === false) throw new Error(sent.body || 'HTTP ' + sent.status);
      } catch (e) {
        log.error(`order run ${runId}: report failed`, e);
        await sql`update order_runs set error = ${'שליחת המייל נכשלה: ' + short(e)} where id = ${runId}`;
      }
    }
    return true;
  }

  async function cancelRun(runId) {
    const rows = await sql`update order_runs set status = 'failed', error = 'בוטל', finished_at = now()
                           where id = ${runId} and status in ('running', 'stale') returning id`;
    if (!rows.length) return false;
    await sql`update order_run_providers set status = 'failed', error = 'בוטל', finished_at = now()
              where run_id = ${runId} and status not in ('done', 'failed', 'skipped')`;
    return true;
  }

  // The household placed the order on the chain's site (ordered = true), or takes
  // that back. Only a run that built its carts can be marked.
  async function markOrdered(runId, { ordered = true, by = null } = {}) {
    const rows = await sql`update order_runs set ordered_at = ${ordered ? sql`now()` : null}, ordered_by = ${ordered ? by : null}
                           where id = ${runId} and status = 'done' returning id`;
    return rows.length > 0;
  }

  async function listRuns(limit = 20) {
    await sweepStale();
    const runs = await sql`select id, status, started_by, started_at, finished_at, item_count, best_provider, error, ordered_at, ordered_by
                           from order_runs order by started_at desc limit ${limit}`;
    const provs = runs.length
      ? await sql`select run_id, provider, runner, status, step, progress, branch, matched_count, gap_count,
                         subtotal, delivery_fee, discount, total, min_order, cart_url, error
                  from order_run_providers where run_id in ${sql(runs.map(r => r.id))} order by provider`
      : [];
    return runs.map(r => ({ ...r, providers: provs.filter(p => p.run_id === r.id).map(num) }));
  }

  async function getRun(runId) {
    await sweepStale();
    const [run] = await sql`select * from order_runs where id = ${runId}`;
    if (!run) return null;
    const provs = await sql`select * from order_run_providers where run_id = ${runId} order by provider`;
    const items = await sql`select * from order_run_items where run_id = ${runId} order by provider, item_name`;
    return {
      run: { ...run, waiting: provs.some(p => p.step === WAITING) },
      providers: provs.map(p => num({ ...p, raw: undefined })),
      items: items.map(num),
    };
  }

  return { startRun, continueRun, finalizeRun, cancelRun, markOrdered, listRuns, getRun, sweepStale, runProvider };
}
