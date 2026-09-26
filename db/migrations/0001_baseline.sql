-- 0001 · baseline: the schema as it was before migrations were tracked (the old schema.sql).
-- Idempotent: safe on an empty database and on an install that already has everything.
-- Applied by `npm run migrate`, or pasted into the Supabase SQL Editor (the last line
-- records it so the runner will not apply it again).

create table if not exists schema_migrations (
  name        text primary key,
  applied_at  timestamptz not null default now()
);

-- הרצה ב־SQL Editor של Supabase. בטוח להריץ שוב: הסקריפט יוצר את מה שחסר
-- ומשדרג התקנה קיימת (מוסיף קטגוריות, מאחד פריטים כפולים).

create table if not exists items (
  id          text primary key,
  name        text not null,
  min_qty     integer not null default 1,  -- הסף: מתחתיו הפריט נכנס לרשימת הקניות
  baseline_qty integer not null default 2, -- הבייסליין: כמה מחזיקים בבית בשגרה
  qty         integer not null default 0,  -- כמה יש עכשיו
  unit        text not null default '',
  level       text not null check (level in ('daily','weekly')),
  category    text not null default '',
  missing     boolean not null default false,
  sort_order  integer not null default 0,
  updated_at  timestamptz not null default now()
);

create table if not exists checks (
  level       text primary key,
  checked_at  timestamptz not null
);

-- One row per digest email that went out, so a cron run that Vercel delivers
-- twice doesn't send the same email twice.
create table if not exists digest_log (
  level    text not null,
  sent_on  date not null,
  primary key (level, sent_on)
);

create index if not exists items_level_idx on items (level, sort_order);

-- ── שדרוג מהגרסה ללא קטגוריות ──────────────────────────────────────────────

alter table items add column if not exists category text not null default '';

-- רווחים מיותרים בשמות מנוקים קודם, כדי שההתאמה לפי שם וגם בדיקת הכפילויות יעבדו.
update items set name = regexp_replace(btrim(name), '\s+', ' ', 'g')
where name <> regexp_replace(btrim(name), '\s+', ' ', 'g');

-- פריטי הבייסליין המקורי מקבלים קטגוריה לפי השם. הקפואים עוברים לרשימה
-- היומית (מקרר ומקפיא). פריטים שהוספתם בעצמכם יופיעו תחת "ללא קטגוריה"
-- עד שתבחרו להם קטגוריה במסך העריכה.
update items set category = v.category, level = v.level
from (values
  ('חלב', 'dairy', 'daily'), ('ביצים', 'dairy', 'daily'), ('גבינה לבנה', 'dairy', 'daily'),
  ('גבינה צהובה', 'dairy', 'daily'), ('יוגורט', 'dairy', 'daily'), ('חמאה', 'dairy', 'daily'),
  ('עגבניות', 'produce', 'daily'), ('מלפפונים', 'produce', 'daily'), ('בצל', 'produce', 'daily'),
  ('פירות', 'produce', 'daily'), ('לימון', 'produce', 'daily'),
  ('לחם (מקפיא)', 'frozen', 'daily'), ('חלבון קפוא', 'frozen', 'daily'),
  ('אורז', 'food', 'weekly'), ('פסטה', 'food', 'weekly'), ('קוסקוס / בורגול', 'food', 'weekly'),
  ('קמח', 'food', 'weekly'), ('סוכר', 'food', 'weekly'), ('קטניות', 'food', 'weekly'),
  ('שמן', 'food', 'weekly'), ('רסק עגבניות', 'food', 'weekly'),
  ('שימורים (תירס/טונה)', 'food', 'weekly'), ('רטבים', 'food', 'weekly'),
  ('תבלינים', 'food', 'weekly'), ('קפה / תה', 'food', 'weekly'),
  ('שקיות אשפה', 'household', 'weekly'), ('נייר סופג', 'household', 'weekly'),
  ('נייר אפייה / אלומיניום', 'household', 'weekly'), ('סבון כלים', 'household', 'weekly')
) as v(name, category, level)
where items.name = v.name and items.category = '';

-- ── שדרוג: בייסליין, סף וכמות נוכחית ───────────────────────────────────────
-- הסף הוא המינימום הקיים (min_qty). הבייסליין מתחיל מכפול הסף, והכמות
-- הנוכחית מניחה מלאי מלא — חוץ מפריטים שכבר סומנו כחסרים, שמתחילים מתחת לסף.
-- את כל המספרים אפשר לתקן אחר כך מתוך האפליקציה.

alter table items add column if not exists baseline_qty integer;
alter table items add column if not exists qty integer;

update items set baseline_qty = min_qty * 2 where baseline_qty is null;
update items set qty = case when missing then greatest(min_qty - 1, 0) else baseline_qty end
where qty is null;

alter table items alter column baseline_qty set default 2;
alter table items alter column baseline_qty set not null;
alter table items alter column qty set default 0;
alter table items alter column qty set not null;

-- ── ללא כפילויות ───────────────────────────────────────────────────────────

-- מכל שם כפול נשאר העותק הראשון; אם אחד העותקים סומן כחסר — הוא נשאר חסר.
update items k set missing = true
where not k.missing
  and exists (select 1 from items d where lower(d.name) = lower(k.name) and d.missing);

delete from items a using items b
where lower(a.name) = lower(b.name)
  and (a.sort_order, a.id) > (b.sort_order, b.id);

create unique index if not exists items_name_unique on items (lower(name));

insert into schema_migrations (name) values ('0001_baseline.sql') on conflict do nothing;
