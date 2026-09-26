import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCode, guessProvider, storeCode, waitForCode } from '../../lib/ordering/otp.js';
import { TEST_URL, freshDb } from '../helpers/db.js';

test('otp: the code is pulled out of Hebrew and English SMS texts', () => {
  assert.equal(extractCode('קוד האימות שלך לרמי לוי הוא 482913'), '482913');
  assert.equal(extractCode('רמי לוי: 7731 הוא קוד הכניסה שלך, תקף ל-5 דקות'), '7731');
  assert.equal(extractCode('Your Rami Levy verification code is 55012. Valid for 10 minutes'), '55012');
  assert.equal(extractCode('הקוד: 12-34'), null, 'split digits are not a code');
  assert.equal(extractCode('בלי מספרים'), null);
  assert.equal(extractCode('הזמנה 123456789 נשלחה, קוד 9988'), '9988', 'the number after "קוד" wins over a longer one');
  assert.equal(guessProvider('קוד האימות שלך לרמי לוי הוא 1', ''), 'ramilevy');
  assert.equal(guessProvider('code 1234', 'RamiLevy'), 'ramilevy');
  assert.equal(guessProvider('code 1234', 'Bank'), null);
});

test('otp: codes are stored, claimed once, in arrival order, and only after the request', { skip: !TEST_URL && 'TEST_POSTGRES_URL not set' }, async () => {
  const sql = await freshDb();
  try {
    assert.deepEqual(await storeCode(sql, { text: 'אין כאן קוד' }), { ok: false, error: 'no code in message' });
    const before = new Date(Date.now() - 1000);
    // A code that arrived before anyone asked is ignored.
    await sql`insert into otp_codes (provider, code, received_at) values ('ramilevy', '000000', now() - interval '1 hour')`;
    let ticks = 0;
    const none = await waitForCode(sql, { provider: 'ramilevy', since: before, timeoutMs: 10, pollMs: 1, onTick: async () => { ticks++; } });
    assert.equal(none, null);
    assert.ok(ticks >= 1, 'the heartbeat ran while waiting');

    const r = await storeCode(sql, { text: 'קוד האימות שלך לרמי לוי הוא 482913', sender: 'RamiLevy' });
    assert.deepEqual(r, { ok: true, code: '••••13', provider: 'ramilevy' });
    assert.equal(await waitForCode(sql, { provider: 'ramilevy', since: before, timeoutMs: 10, pollMs: 1 }), '482913');
    assert.equal(await waitForCode(sql, { provider: 'ramilevy', since: before, timeoutMs: 10, pollMs: 1 }), null, 'a code is used once');

    // A code the phone couldn't attribute to a chain still serves any chain.
    await storeCode(sql, { code: '5555', sender: 'unknown' });
    assert.equal(await waitForCode(sql, { provider: 'ramilevy', since: before, timeoutMs: 10, pollMs: 1 }), '5555');
    // Another chain's code is not taken.
    await sql`insert into otp_codes (provider, code) values ('other', '7777')`;
    assert.equal(await waitForCode(sql, { provider: 'ramilevy', since: before, timeoutMs: 10, pollMs: 1 }), null);

    // The wait returns as soon as a code lands.
    const late = waitForCode(sql, { provider: 'ramilevy', since: new Date(), timeoutMs: 5000, pollMs: 5 });
    await new Promise(r => setTimeout(r, 20));
    await storeCode(sql, { text: 'code 246810', provider: 'ramilevy' });
    assert.equal(await late, '246810');
  } finally { await sql.end(); }
});
