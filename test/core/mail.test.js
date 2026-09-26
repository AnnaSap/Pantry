import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sendMail, recipients, mailConfigured, appUrl, esc } from '../../lib/core/mail.js';

const env = { RESEND_API_KEY: 'k', DIGEST_TO: 'a@x.il, b@x.il', DIGEST_FROM: 'P <p@x.il>' };

test('recipients and configuration', () => {
  assert.deepEqual(recipients(env), ['a@x.il', 'b@x.il']);
  assert.equal(mailConfigured(env), true);
  assert.equal(mailConfigured({ RESEND_API_KEY: 'k' }), false);
  assert.equal(appUrl({ APP_URL: 'https://p.example' }), 'https://p.example');
  assert.equal(appUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'p.vercel.app' }), 'https://p.vercel.app');
  assert.equal(appUrl({}), '');
  assert.equal(esc('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
});

test('sendMail posts to Resend with from/to/subject and reports the status', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => '{"id":"1"}' }; };
  const r = await sendMail({ subject: 's', text: 't', html: '<b>h</b>' }, { env, fetchFn });
  assert.equal(r.ok, true);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.headers.authorization, 'Bearer k');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body, { from: 'P <p@x.il>', to: ['a@x.il', 'b@x.il'], subject: 's', text: 't', html: '<b>h</b>' });
});

test('sendMail does not throw on a provider rejection', async () => {
  const fetchFn = async () => ({ ok: false, status: 422, text: async () => 'bad' });
  const r = await sendMail({ subject: 's', text: 't', html: 'h' }, { env, fetchFn });
  assert.deepEqual(r, { ok: false, status: 422, body: 'bad' });
});

test('sendMail refuses without configuration', async () => {
  const r = await sendMail({ subject: 's' }, { env: {}, fetchFn: async () => { throw new Error('must not be called'); } });
  assert.equal(r.status, 503);
});
