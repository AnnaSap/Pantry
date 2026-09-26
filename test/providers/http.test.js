import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonFetch, money } from '../../lib/providers/http.js';
import { stub } from '../helpers/stub.js';

test('jsonFetch: JSON-encodes object params, times out, and reports HTTP errors without the request body', async () => {
  const calls = [];
  const fetchFn = stub([['ok', { fine: 1 }]], calls);
  const r = await jsonFetch('https://x.test/ok', { query: { a: { b: 1 }, c: 'd', e: null }, fetchFn });
  assert.deepEqual(r, { fine: 1 });
  const u = new URL(calls[0].url);
  assert.equal(u.searchParams.get('a'), '{"b":1}');
  assert.equal(u.searchParams.get('c'), 'd');
  assert.equal(u.searchParams.has('e'), false);
  assert.equal(calls[0].init.headers['user-agent'].includes('Mozilla'), true);

  const slow = (url, init) => new Promise((_, rej) => init.signal.addEventListener('abort', () => { const e = new Error('x'); e.name = 'AbortError'; rej(e); }));
  await assert.rejects(jsonFetch('https://x.test/slow', { fetchFn: slow, timeoutMs: 5 }), /timed out/);

  const bad = async () => ({ ok: false, status: 500, text: async () => 'boom' });
  await assert.rejects(jsonFetch('https://x.test/p', { method: 'POST', body: { password: 'hunter2' }, fetchFn: bad }),
    e => e.status === 500 && /HTTP 500/.test(e.message) && !/hunter2/.test(e.message));
  assert.equal(money('12.5'), 12.5);
  assert.equal(money(undefined), null);
  assert.equal(money(null), null, 'a missing price is not zero');
  assert.equal(money(0), 0);

  // A 3xx that carries JSON is a success (SelfPoint's area lookup answers 303).
  const r303 = await jsonFetch('https://x.test/a', { fetchFn: async () => ({ ok: false, status: 303, text: async () => '{"id":1}' }) });
  assert.deepEqual(r303, { id: 1 });
  const arr = [];
  await jsonFetch('https://x.test/ok', { query: { t: [1, 5] }, fetchFn: stub([['ok', {}]], arr) });
  assert.deepEqual(new URL(arr[0].url).searchParams.getAll('t'), ['1', '5']);
});
