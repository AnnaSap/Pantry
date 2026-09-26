// A real Postgres for the tests that need one. Set TEST_POSTGRES_URL (a
// throwaway database — every test file drops and recreates the public
// schema); without it those tests are skipped.
//
//   docker run -d --rm --name pantry-test-pg -p 55432:5432 \
//     -e POSTGRES_PASSWORD=test -e POSTGRES_DB=pantry_test postgres:16-alpine
//   TEST_POSTGRES_URL=postgres://postgres:test@localhost:55432/pantry_test npm test

import postgres from 'postgres';
import { migrate } from '../../db/migrate.js';

export const TEST_URL = process.env.TEST_POSTGRES_URL || '';

export async function freshDb() {
  const sql = postgres(TEST_URL, { prepare: false, max: 2, onnotice: () => {} });
  await sql`drop schema public cascade`;
  await sql`create schema public`;
  await migrate(sql, { log: () => {} });
  return sql;
}
