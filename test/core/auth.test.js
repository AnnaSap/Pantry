import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorize } from '../../lib/core/auth.js';

test('authorize refuses a request without a bearer token before asking Supabase', async () => {
  assert.deepEqual(await authorize({ headers: {} }), { status: 401, message: 'not signed in' });
  assert.deepEqual(await authorize({ headers: { authorization: 'Basic abc' } }), { status: 401, message: 'not signed in' });
});
