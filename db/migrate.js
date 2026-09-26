// Applies db/migrations/*.sql in name order, once each, recording every
// applied file in schema_migrations. Each file runs in its own transaction.
//
//   npm run migrate            (reads POSTGRES_URL from .env.local or the environment)
//
// The files are plain SQL, so any of them can also be pasted into Supabase's
// SQL Editor; each one ends by inserting its own row into schema_migrations,
// which is how the runner knows to skip it afterwards.

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

export async function migrate(sql, { dir = MIGRATIONS_DIR, log = console.log } = {}) {
  await sql`create table if not exists schema_migrations (
    name text primary key, applied_at timestamptz not null default now())`;
  const files = (await readdir(dir)).filter(f => /^\d{4}_.+\.sql$/.test(f)).sort();
  const applied = new Set((await sql`select name from schema_migrations`).map(r => r.name));
  const done = [];
  for (const name of files) {
    if (applied.has(name)) { log(`skip     ${name}`); continue; }
    const text = await readFile(path.join(dir, name), 'utf8');
    await sql.begin(async tx => {
      await tx.unsafe(text);
      await tx`insert into schema_migrations (name) values (${name}) on conflict do nothing`;
    });
    log(`applied  ${name}`);
    done.push(name);
  }
  return done;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.env.POSTGRES_URL) {
    console.error('POSTGRES_URL is not set (put it in .env.local, e.g. via `vercel env pull .env.local`)');
    process.exit(1);
  }
  const { default: postgres } = await import('postgres');
  // `if not exists` clauses raise NOTICEs on re-runs; they are not news.
  const sql = postgres(process.env.POSTGRES_URL, { prepare: false, onnotice: () => {} });
  try {
    const done = await migrate(sql);
    console.log(done.length ? `${done.length} migration(s) applied` : 'nothing to apply');
  } catch (e) {
    console.error('migration failed:', e.message);
    process.exitCode = 1;
  } finally {
    await sql.end();
  }
}
