-- 0003 · automatic ordering: pinned products per provider, order runs with one
-- cart per provider, per-item results, and the unit weight that turns pantry
-- units into kilograms for produce. Idempotent.

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

-- ── units → kg ──────────────────────────────────────────────────────────────
-- How much one pantry unit weighs. null = unknown, which is a gap when the
-- pinned product is sold by weight. The defaults below are the same table as
-- lib/weights.js (test/weights.test.js keeps them in sync).

alter table items add column if not exists unit_weight_g integer check (unit_weight_g > 0);

update items set unit_weight_g = v.grams
from (values
  ('עגבנייה', 130), ('עגבניה', 130), ('עגבניות', 130),
  ('מלפפון', 110), ('מלפפונים', 110),
  ('בצל', 150), ('בצלים', 150),
  ('לימון', 100), ('לימונים', 100),
  ('תפוח', 180), ('תפוחים', 180), ('תפוח עץ', 180), ('תפוחי עץ', 180),
  ('בננה', 120), ('בננות', 120),
  ('תפוז', 180), ('תפוזים', 180),
  ('קלמנטינה', 80), ('קלמנטינות', 80),
  ('אגס', 170), ('אגסים', 170),
  ('פלפל', 150), ('פלפלים', 150),
  ('גזר', 80), ('גזרים', 80),
  ('תפוח אדמה', 170), ('תפוחי אדמה', 170),
  ('בטטה', 250), ('בטטות', 250),
  ('קישוא', 200), ('קישואים', 200),
  ('חציל', 350), ('חצילים', 350),
  ('אבוקדו', 200),
  ('שום', 50), ('ראש שום', 50),
  ('חסה', 500),
  ('כרוב', 900),
  ('כרובית', 800),
  ('ברוקולי', 500),
  ('אפרסק', 150), ('אפרסקים', 150),
  ('נקטרינה', 150), ('נקטרינות', 150),
  ('שזיף', 60), ('שזיפים', 60),
  ('קיווי', 80),
  ('מנגו', 350),
  ('רימון', 300), ('רימונים', 300),
  ('אשכולית', 250), ('אשכוליות', 250),
  ('מלון', 1500),
  ('אבטיח', 4000),
  ('ענבים', 500),
  ('סלק', 100),
  ('כרישה', 250),
  ('בצל ירוק', 80), ('כוסברה', 80), ('פטרוזיליה', 80), ('שמיר', 80), ('נענע', 80)
) as v(name, grams)
where items.unit_weight_g is null
  and lower(regexp_replace(regexp_replace(items.name, '\([^)]*\)', ' ', 'g'), '\s+', ' ', 'g')) = lower(v.name)
   or items.unit_weight_g is null and lower(btrim(items.name)) = lower(v.name);

-- ── pinned products ─────────────────────────────────────────────────────────
-- One row per pantry item per provider: the exact product the household chose
-- ("pin first"). Runs never search; an item without a pin is a gap.

create table if not exists provider_products (
  provider        text not null,                 -- 'tivtaam' | 'ramilevy'
  item_id         text not null references items(id) on delete cascade,
  product_id      text not null,                 -- the provider's product id
  product_name    text not null,                 -- the precise name, as the provider spells it
  query           text not null default '',      -- what was searched to find it
  unit_price      numeric(10,2),                 -- last seen price (per unit or per kg)
  sold_by         text not null default 'unit' check (sold_by in ('unit', 'weight')),
  weight_step_kg  numeric(6,3),                  -- the provider's weight resolution, for weight products
  meta            jsonb not null default '{}',   -- barcode, image, branch product id…
  pinned_at       timestamptz not null default now(),
  primary key (provider, item_id)
);

-- ── runs ────────────────────────────────────────────────────────────────────

create table if not exists order_runs (
  id             text primary key,
  status         text not null default 'running' check (status in ('running', 'done', 'failed', 'stale')),
  started_by     text not null default '',       -- email of whoever pressed the button
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  heartbeat_at   timestamptz not null default now(),
  item_count     integer not null default 0,     -- shopping-list size at start
  snapshot       jsonb not null default '[]',    -- the shopping list as it was at start
  best_provider  text,                           -- lowest total among the providers that finished
  emailed_at     timestamptz,                    -- claimed before sending, so the report goes once
  error          text
);

-- Only one run at a time: a second insert while one is running fails (23505).
create unique index if not exists order_runs_one_active on order_runs ((true)) where status = 'running';
create index if not exists order_runs_started_idx on order_runs (started_at desc);

-- One cart per provider per run.
create table if not exists order_run_providers (
  run_id         text not null references order_runs(id) on delete cascade,
  provider       text not null,
  runner         text not null default 'vercel', -- who builds this cart: 'vercel' | 'external'
  status         text not null default 'pending'
                 check (status in ('pending', 'login', 'cart', 'pricing', 'done', 'failed', 'skipped')),
  step           text not null default '',       -- progress line shown in the app
  progress       integer not null default 0,     -- items processed so far
  cart_id        text,
  cart_url       text,                           -- where the household approves the order by hand
  branch         text,                           -- the store/branch that serves the address
  matched_count  integer not null default 0,
  gap_count      integer not null default 0,
  subtotal       numeric(10,2),
  delivery_fee   numeric(10,2),
  discount       numeric(10,2),
  total          numeric(10,2),
  min_order      numeric(10,2),
  raw            jsonb not null default '{}',    -- the provider's cart response, for debugging
  error          text,
  started_at     timestamptz,
  finished_at    timestamptz,
  primary key (run_id, provider)
);

-- One row per item per provider.
create table if not exists order_run_items (
  run_id         text not null,
  provider       text not null,
  item_id        text not null,
  item_name      text not null,
  wanted_qty     integer not null,               -- pantry units to buy
  status         text not null
                 check (status in ('matched', 'unpinned', 'needs_weight', 'out_of_stock', 'not_found', 'error')),
  product_id     text,
  product_name   text,
  sold_by        text not null default 'unit' check (sold_by in ('unit', 'weight')),
  qty            numeric(10,3),                  -- what went into the cart: units, or kg for weight
  unit_price     numeric(10,2),                  -- per unit, or per kg
  line_total     numeric(10,2),
  note           text,
  primary key (run_id, provider, item_id),
  foreign key (run_id, provider) references order_run_providers (run_id, provider) on delete cascade
);

insert into schema_migrations (name) values ('0003_ordering.sql') on conflict do nothing;
