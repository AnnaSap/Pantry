import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunner } from '../../lib/ordering/run.js';
import { TEST_URL, freshDb } from '../helpers/db.js';

const skip = !TEST_URL && 'TEST_POSTGRES_URL not set';
const env = {
  DELIVERY_CITY: 'תל אביב', DELIVERY_STREET: 'הרצל', DELIVERY_HOUSE: '12',
  PROVIDER_FAKE_USER: 'u', PROVIDER_FAKE_PASS: 'p',
  PROVIDER_FAR_USER: 'u', PROVIDER_FAR_PASS: 'p', PROVIDER_FAR_RUNNER: 'external',
};

// A provider that behaves like a real one, in memory.
function fakeProvider(id, opts = {}) {
  const calls = [];
  return {
    id, name: 'פייק ' + id, site: 'https://' + id + '.test', cartUrl: () => 'https://' + id + '.test/cart',
    calls,
    async resolveDelivery(address) { calls.push(['delivery', address]); return { branchId: '1', branchName: 'סניף בדיקה', areaId: 'a', deliveryFee: 20 }; },
    async search(q) { calls.push(['search', q]); return (opts.catalog || {})[q] || []; },
    async login(creds, delivery, extra) {
      calls.push(['login', creds, delivery, extra]);
      if (opts.loginError && (!opts.loginErrorOnlyWithCreds || creds.user)) throw opts.loginError;
      return { token: 't', userId: 1, branchId: delivery.branchId };
    },
    async setCart(session, lines) {
      calls.push(['setCart', lines]);
      if (opts.cartError) throw opts.cartError;
      return {
        cartId: 'c1', cartUrl: 'https://' + id + '.test/cart/c1',
        lines: lines.filter(l => l.productId !== 'gone').map(l => ({
          productId: l.productId, qty: l.qty, unitPrice: l.productId === 'tom' ? 8.9 : 7,
          lineTotal: Math.round((l.productId === 'tom' ? 8.9 : 7) * l.qty * 100) / 100, inStock: l.productId !== 'oos',
        })),
        subtotal: null, deliveryFee: 25, discount: null, total: null, raw: { ok: true },
      };
    },
  };
}

async function seedItems(sql, rows) {
  let n = 0;
  for (const r of rows) {
    // "Missing" is derived: qty < min_qty (the seeds keep min 1, so qty 0 = missing).
    await sql`insert into items (id, name, min_qty, baseline_qty, qty, unit, level, category, sort_order, unit_weight_g, pack_size)
              values (${r.id}, ${r.name}, ${r.min ?? 1}, ${r.baseline ?? 3}, ${r.qty ?? 0}, '', 'daily', 'produce', ${n++}, ${r.g ?? null}, ${r.pack ?? null})`;
  }
}
const pin = (sql, provider, item_id, product_id, sold_by = 'unit') =>
  sql`insert into provider_products (provider, item_id, product_id, product_name, sold_by, weight_step_kg, meta)
      values (${provider}, ${item_id}, ${product_id}, ${'מוצר ' + product_id}, ${sold_by}, ${sold_by === 'weight' ? 0.1 : null}, '{}')`;

test('a run builds one priced cart per enabled provider, records gaps, and emails once', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [
      { id: 'milk', name: 'חלב', min: 2, baseline: 3, qty: 1 },         // under its threshold: wants 2
      { id: 'tom', name: 'עגבניות', min: 2, baseline: 4, qty: 1, g: 130 }, // wants 3 → 0.4 kg
      { id: 'cuc', name: 'מלפפונים', baseline: 2, qty: 0, g: null },    // weight pin, no weight → gap
      { id: 'oos', name: 'לחם', baseline: 2, qty: 0 },                   // out of stock at the provider
      { id: 'gone', name: 'קפה', baseline: 2, qty: 0 },                  // pinned product vanished
      { id: 'nopin', name: 'תה', baseline: 2, qty: 0 },                  // no pin, nothing in the catalog
      { id: 'auto', name: 'שמן זית', baseline: 2, qty: 0 },               // no pin → the cheapest fit is picked
      { id: 'full', name: 'סוכר', baseline: 2, qty: 2, missing: false }, // at its baseline: not ordered
      { id: 'topup', name: 'קמח', baseline: 4, qty: 3, missing: false }, // under the baseline, not the threshold: rides along
    ]);
    await pin(sql, 'fake', 'milk', 'm1');
    await pin(sql, 'fake', 'topup', 'f1');
    await pin(sql, 'fake', 'tom', 'tom', 'weight');
    await pin(sql, 'fake', 'cuc', 'cuc', 'weight');
    await pin(sql, 'fake', 'oos', 'oos');
    await pin(sql, 'fake', 'gone', 'gone');

    const olive = (id, name, price) => ({ productId: id, name, price, inStock: true, soldBy: 'unit', meta: {} });
    const fake = fakeProvider('fake', { catalog: { 'שמן זית': [olive('o1', 'שמן זית כתית 750', 39.9), olive('o2', 'שמן זית כתית 1 ליטר', 34.5), olive('o3', 'שמן קנולה', 9.9)] } });
    const reports = [];
    const r = createRunner({ sql, providers: { fake }, env, report: async d => { reports.push(d); return { ok: true }; }, log: { error() {} } });

    const started = await r.startRun({ startedBy: 'me@x.il' });
    assert.ok(started.id);
    assert.deepEqual(await r.startRun(), { status: 409, error: 'running', id: started.id }, 'one run at a time');

    const res = await r.continueRun(started.id, { runner: 'vercel' });
    assert.deepEqual(res, { ok: true, finished: true });

    const d = await r.getRun(started.id);
    assert.equal(d.run.status, 'done');
    assert.equal(d.run.best_provider, 'fake');
    assert.equal(d.run.item_count, 8);
    assert.equal(d.run.started_by, 'me@x.il');
    const p = d.providers[0];
    assert.deepEqual([p.status, p.branch, p.matched_count, p.gap_count, p.cart_url], ['done', 'סניף בדיקה', 4, 4, 'https://fake.test/cart/c1']);
    assert.deepEqual([p.subtotal, p.delivery_fee, p.total], [38.56, 25, 63.56]);

    const by = Object.fromEntries(d.items.map(i => [i.item_id, i]));
    assert.deepEqual([by.milk.status, by.milk.qty, by.milk.unit_price, by.milk.line_total], ['matched', 2, 7, 14]);
    assert.deepEqual([by.tom.status, by.tom.sold_by, by.tom.qty, by.tom.line_total, by.tom.note], ['matched', 'weight', 0.4, 3.56, '3 יח׳ × 130 ג׳ ≈ 0.4 ק"ג']);
    assert.equal(by.cuc.status, 'needs_weight');
    assert.equal(by.oos.status, 'out_of_stock');
    assert.equal(by.gone.status, 'not_found');
    assert.deepEqual([by.nopin.status, by.nopin.note], ['not_found', 'לא נמצא מוצר מתאים בחיפוש']);
    assert.deepEqual([by.auto.status, by.auto.product_name, by.auto.line_total, by.auto.note], ['matched', 'שמן זית כתית 1 ליטר', 14, 'נבחר אוטומטית: הזול מבין 2'], 'the cheapest of the two olive oils (priced by the fake cart at 7); canola does not fit the name');
    assert.equal(by.full, undefined);
    assert.deepEqual([by.topup.status, by.topup.wanted_qty, by.topup.line_total, by.topup.note], ['matched', 1, 7, 'השלמה לבייסליין'], 'topped up to the baseline, and says so');
    const [autoPinRow] = await sql`select product_id, auto, query from provider_products where provider = 'fake' and item_id = 'auto'`;
    assert.deepEqual(autoPinRow, { product_id: 'o2', auto: true, query: 'שמן זית' }, 'the automatic pick is saved as an auto pin');

    const sent = fake.calls.find(c => c[0] === 'setCart')[1];
    assert.deepEqual(sent.map(l => [l.productId, l.qty, l.soldBy]), [['m1', 2, 'unit'], ['tom', 0.4, 'weight'], ['oos', 2, 'unit'], ['gone', 2, 'unit'], ['o2', 2, 'unit'], ['f1', 1, 'unit']]);
    assert.deepEqual(fake.calls.filter(c => c[0] === 'search').map(c => c[1]), ['תה', 'שמן זית'], 'only items without a hand pin are searched');
    assert.equal(fake.calls.find(c => c[0] === 'login')[1].user, 'u');

    assert.equal(reports.length, 1);
    assert.equal(reports[0].run.id, started.id);
    // Continuing a finished run does nothing and sends nothing more.
    assert.deepEqual(await r.continueRun(started.id), { ok: false, reason: 'done' });
    assert.equal(reports.length, 1);
  } finally { await sql.end(); }
});

test('a provider that fails or needs 2FA does not stop the others; external providers wait for their runner', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    await pin(sql, 'fake', 'milk', 'm1');
    await pin(sql, 'far', 'milk', 'm2');
    const otp = Object.assign(new Error('דורש SMS'), { code: 'needs_2fa' });
    const bad = fakeProvider('fake', { loginError: new Error('wrong password') });
    const far = fakeProvider('far');
    const sms = fakeProvider('sms', { loginError: otp });
    // A chain with a guest mode whose sign-in stops at a captcha prices the list as a guest instead.
    const soft = fakeProvider('soft', { loginError: Object.assign(new Error('captcha'), { code: 'captcha' }), loginErrorOnlyWithCreds: true });
    soft.guest = true;
    await pin(sql, 'soft', 'milk', 'm3');
    const reports = [];
    const r = createRunner({ sql, providers: { fake: bad, far, sms, soft }, env: { ...env, PROVIDER_SMS_USER: 'u', PROVIDER_SMS_PASS: 'p', PROVIDER_SOFT_USER: 'u', PROVIDER_SOFT_PASS: 'p' },
                             report: async d => { reports.push(d); return { ok: true }; }, log: { error() {} } });
    const { id } = await r.startRun();
    assert.deepEqual(await r.continueRun(id, { runner: 'vercel' }), { ok: true, finished: false }, 'the external provider is still pending');
    let d = await r.getRun(id);
    const st = Object.fromEntries(d.providers.map(p => [p.provider, p]));
    assert.equal(st.fake.status, 'failed'); assert.match(st.fake.error, /wrong password/);
    assert.equal(st.sms.status, 'skipped'); assert.match(st.sms.error, /SMS/);
    assert.equal(st.soft.status, 'done'); assert.match(st.soft.error, /ההתחברות לחשבון לא הושלמה: captcha/);
    const softLogins = soft.calls.filter(c => c[0] === 'login');
    assert.equal(softLogins.length, 2); assert.equal(softLogins[1][1].user, '', 'the second attempt is the guest one');
    const otpArg = soft.calls.find(c => c[0] === 'login')[3];
    assert.equal(typeof otpArg?.otp?.wait, 'function', 'login gets the otp helper');
    assert.equal(st.far.status, 'pending'); assert.equal(st.far.runner, 'external');
    assert.equal(d.run.status, 'running');
    assert.equal(reports.length, 0);

    assert.deepEqual(await r.continueRun(id, { runner: 'external' }), { ok: true, finished: true });
    d = await r.getRun(id);
    assert.equal(d.run.status, 'done');
    assert.equal(d.run.best_provider, 'far');
    assert.equal(reports.length, 1, 'whoever finishes last sends the one report');
  } finally { await sql.end(); }
});

test('a run whose heartbeat stopped goes stale, can be continued, and can be cancelled', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    await pin(sql, 'fake', 'milk', 'm1');
    const fake = fakeProvider('fake');
    const r = createRunner({ sql, providers: { fake }, env, report: async () => ({ ok: true }), log: { error() {} } });
    const { id } = await r.startRun();
    await sql`update order_runs set heartbeat_at = now() - interval '10 minutes' where id = ${id}`;
    let runs = await r.listRuns();
    assert.equal(runs[0].status, 'stale');
    assert.match(runs[0].error, /להמשיך/);
    const second = await r.startRun();
    assert.ok(second.id, 'a stale run no longer blocks a new one');
    assert.deepEqual(await r.continueRun(id, { runner: 'vercel' }), { ok: false, reason: 'another_running' }, 'but it cannot be picked up while the new one runs');

    assert.equal(await r.cancelRun(second.id), true);
    const c = await r.getRun(second.id);
    assert.deepEqual([c.run.status, c.run.error, c.providers[0].status], ['failed', 'בוטל', 'failed']);
    assert.equal(await r.cancelRun(second.id), false, 'already finished');

    assert.deepEqual(await r.continueRun(id, { runner: 'vercel' }), { ok: true, finished: true });
    assert.equal((await r.getRun(id)).run.status, 'done');
  } finally { await sql.end(); }
});

test('a finished run stays open until it is marked ordered, and the mark can be taken back', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    await pin(sql, 'fake', 'milk', 'm1');
    const r = createRunner({ sql, providers: { fake: fakeProvider('fake') }, env, report: async () => ({ ok: true }), log: { error() {} } });
    const { id } = await r.startRun();
    assert.equal(await r.markOrdered(id, { by: 'a@b.c' }), false, 'a running run cannot be marked');
    await r.continueRun(id, { runner: 'vercel' });
    let run = (await r.getRun(id)).run;
    assert.deepEqual([run.status, run.ordered_at], ['done', null]);

    assert.equal(await r.markOrdered(id, { by: 'a@b.c' }), true);
    run = (await r.getRun(id)).run;
    assert.ok(run.ordered_at instanceof Date);
    assert.equal(run.ordered_by, 'a@b.c');
    assert.ok((await r.listRuns())[0].ordered_at, 'the list carries the mark too');

    assert.equal(await r.markOrdered(id, { ordered: false }), true);
    run = (await r.getRun(id)).run;
    assert.deepEqual([run.ordered_at, run.ordered_by], [null, null]);

    const failed = await r.startRun();
    await r.cancelRun(failed.id);
    assert.equal(await r.markOrdered(failed.id), false, 'a failed run cannot be marked');
  } finally { await sql.end(); }
});

test('an item sold in packs orders whole packs, not one product per unit', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [
      { id: 'eggs', name: 'ביצים', min: 6, baseline: 12, qty: 0, pack: 12 },  // wants 12 eggs → 1 tray
      { id: 'tp', name: 'נייר טואלט', min: 10, baseline: 40, qty: 5, pack: 30 }, // wants 35 rolls → 2 packs
    ]);
    await pin(sql, 'fake', 'eggs', 'e1');
    await pin(sql, 'fake', 'tp', 't1');
    const fake = fakeProvider('fake');
    const r = createRunner({ sql, providers: { fake }, env, report: async () => ({ ok: true }) });
    const { id } = await r.startRun();
    await r.continueRun(id);
    const sent = fake.calls.find(c => c[0] === 'setCart')[1];
    assert.deepEqual(sent.map(l => [l.productId, l.qty]), [['e1', 1], ['t1', 2]]);
    const by = Object.fromEntries((await r.getRun(id)).items.map(i => [i.item_id, i]));
    assert.deepEqual([by.eggs.wanted_qty, by.eggs.qty, by.eggs.note], [12, 1, '12 יח׳ → 1 אריזה של 12']);
    assert.deepEqual([by.tp.wanted_qty, by.tp.qty, by.tp.note], [35, 2, '35 יח׳ → 2 אריזות של 30']);
  } finally { await sql.end(); }
});

test('ORDER_AUTO_PICK=0 keeps runs to hand-pinned products', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    const fake = fakeProvider('fake', { catalog: { 'חלב': [{ productId: 'm', name: 'חלב', price: 5, inStock: true, soldBy: 'unit', meta: {} }] } });
    const r = createRunner({ sql, providers: { fake }, env: { ...env, ORDER_AUTO_PICK: '0' }, report: async () => ({ ok: true }) });
    const { id } = await r.startRun();
    await r.continueRun(id);
    const d = await r.getRun(id);
    assert.equal(d.items[0].status, 'unpinned');
    assert.equal(fake.calls.some(c => c[0] === 'search'), false);
  } finally { await sql.end(); }
});

test('startRun refuses without an address, providers, or a shopping list', { skip }, async () => {
  const sql = await freshDb();
  try {
    const fake = fakeProvider('fake');
    const mk = e => createRunner({ sql, providers: { fake }, env: e, report: async () => ({ ok: true }) });
    assert.deepEqual(await mk({}).startRun(), { status: 503, error: 'no_address' });
    assert.deepEqual(await mk({ DELIVERY_CITY: 'a', DELIVERY_STREET: 'b', DELIVERY_HOUSE: '1' }).startRun(), { status: 503, error: 'no_providers' });
    assert.deepEqual(await mk(env).startRun(), { status: 400, error: 'empty' });
    // Items under their baseline alone don't make an order; only the shopping list does.
    await seedItems(sql, [{ id: 'flour', name: 'קמח', baseline: 4, qty: 3, missing: false }]);
    assert.deepEqual(await mk(env).startRun(), { status: 400, error: 'empty' });
  } finally { await sql.end(); }
});

test('the deadline guard leaves the run waiting instead of being cut off', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    await pin(sql, 'fake', 'milk', 'm1');
    const fake = fakeProvider('fake');
    const r = createRunner({ sql, providers: { fake }, env, report: async () => ({ ok: true }), deadline: () => Date.now() + 1000, minRemainingMs: 30000 });
    const { id } = await r.startRun();
    assert.deepEqual(await r.continueRun(id), { ok: true, waiting: true });
    const d = await r.getRun(id);
    assert.equal(d.run.waiting, true);
    assert.equal(d.providers[0].status, 'pending');
    const r2 = createRunner({ sql, providers: { fake }, env, report: async () => ({ ok: true }) });
    assert.deepEqual(await r2.continueRun(id), { ok: true, finished: true });
  } finally { await sql.end(); }
});

test('browser providers wait for the browser runner, which builds them through the page with the page\'s session', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    await pin(sql, 'home', 'milk', 'm1');
    await pin(sql, 'away', 'milk', 'm2');
    const home = fakeProvider('home');
    const away = fakeProvider('away');
    for (const p of [home, away]) p.browser = { home: 'https://' + p.id + '.test/' };
    // What lib/ordering/browser.js createBrowser hands the runner: a page fetchFn and the page's session.
    const opened = [], closed = [];
    const pageFetchFn = async () => {};
    const browser = {
      async open(p) {
        opened.push(p.id);
        return { fetchFn: pageFetchFn, session: async delivery => (p.id === 'home' ? { token: 'from-page', branchId: delivery.branchId } : null),
                 close: async () => { closed.push(p.id); } };
      },
    };
    const benv = { ...env, PROVIDER_HOME_RUNNER: 'browser', PROVIDER_AWAY_RUNNER: 'browser' };
    const onVercel = createRunner({ sql, providers: { home, away }, env: benv, report: async () => ({ ok: true }), log: { error() {} } });
    const { id } = await onVercel.startRun();
    assert.deepEqual(await onVercel.continueRun(id, { runner: 'vercel' }), { ok: true, finished: false });
    let d = await onVercel.getRun(id);
    assert.deepEqual(d.providers.map(p => [p.provider, p.status, p.runner]), [['away', 'pending', 'browser'], ['home', 'pending', 'browser']]);

    const atHome = createRunner({ sql, providers: { home, away }, env: benv, browser, report: async () => ({ ok: true }), log: { error() {} } });
    assert.deepEqual(await atHome.continueRun(id, { runner: 'browser' }), { ok: true, finished: true });
    d = await atHome.getRun(id);
    const st = Object.fromEntries(d.providers.map(p => [p.provider, p]));
    assert.deepEqual(opened, ['away', 'home']);
    assert.deepEqual(closed, ['away', 'home']); // each chain's tab closes when it is done, signed in or not
    assert.equal(st.home.status, 'done');
    assert.equal(home.calls.some(c => c[0] === 'login'), false, 'the page\'s session, no sign-in');
    assert.equal(home.calls.find(c => c[0] === 'setCart')[1][0].productId, 'm1');
    assert.equal(st.away.status, 'skipped');
    assert.match(st.away.error, /לא מחוברים לפייק away בדפדפן/);

    // A browser row reached without a browser (runner 'browser' asked of the wrong process) fails clearly.
    const again = await onVercel.startRun();
    assert.deepEqual(await onVercel.continueRun(again.id, { runner: 'browser' }), { ok: true, finished: true });
    assert.ok((await onVercel.getRun(again.id)).providers.every(p => p.status === 'failed' && /מהדפדפן/.test(p.error)));
  } finally { await sql.end(); }
});

test('a chain whose site blocks the browser is priced from its guest mode (the price files), and says so', { skip }, async () => {
  const sql = await freshDb();
  try {
    await seedItems(sql, [{ id: 'milk', name: 'חלב', baseline: 2, qty: 0 }]);
    await pin(sql, 'walled', 'milk', 'm1');
    // Like Victory: the shop with an account, the price files without one.
    const shop = fakeProvider('walled'), files = fakeProvider('walled');
    shop.browser = { home: 'https://walled.test/' };
    const walled = { ...shop, guest: true, forMode: m => (m === 'guest' ? files : shop) };
    const browser = {
      async open() { throw Object.assign(new Error('פייק walled: האתר חסם את הדפדפן האוטומטי (Cloudflare)'), { code: 'blocked' }); },
      explain: e => e.message,
    };
    const benv = { ...env, PROVIDER_WALLED_RUNNER: 'browser' };
    const r = createRunner({ sql, providers: { walled }, env: benv, browser, report: async () => ({ ok: true }), log: { error() {} } });
    const { id } = await r.startRun();
    assert.deepEqual(await r.continueRun(id, { runner: 'browser' }), { ok: true, finished: true });
    const [row] = (await r.getRun(id)).providers;
    assert.equal(row.status, 'done');
    assert.match(row.error, /האתר חסם את הדפדפן \(הגנה מבוטים\) — המחירים מהקבצים שהרשת מפרסמת/);
    assert.equal(shop.calls.length, 0, 'nothing went to the shop');
    assert.equal(files.calls.find(c => c[0] === 'login')[1].user, '', 'priced as a guest');
    assert.ok(files.calls.some(c => c[0] === 'setCart'));

    // Any other browser failure still fails the chain.
    browser.open = async () => { throw new Error('boom'); };
    const again = await r.startRun();
    await r.continueRun(again.id, { runner: 'browser' });
    const [row2] = (await r.getRun(again.id)).providers;
    assert.equal(row2.status, 'failed'); assert.match(row2.error, /boom/);
  } finally { await sql.end(); }
});
