// One-time codes for chains whose sign-in is "we sent you an SMS" (Rami Levy).
//
// The household's phone forwards each such SMS to POST /api/otp (api/otp.js;
// an automation app such as MacroDroid or Tasker does the forwarding, with
// OTP_SECRET as the bearer token). The text lands here, the code is pulled
// out of it and stored in otp_codes. A provider that asked the site to send
// a code then waits for the first unused code received after it asked
// (`waitForCode`), and the runner keeps the run's heartbeat alive meanwhile.
//
// Codes are never logged; only their arrival is.

const CODE_MAX_AGE_MS = 10 * 60 * 1000;

// The verification code in an SMS: a 4–8 digit run, preferring the one that
// follows the word "code" in Hebrew or English. null when there is none.
export function extractCode(text) {
  const s = String(text || '');
  const after = s.match(/(?:קוד(?:\s+\S+){0,3}?|code(?:\s+\S+){0,3}?)\D{0,12}?(\d{4,8})(?!\d)/i);
  if (after) return after[1];
  const any = s.match(/(?<!\d)(\d{4,8})(?!\d)/g);
  return any ? any[0] : null;
}

// Which chain an SMS came from, when its text or sender says.
export function guessProvider(text, sender = '') {
  const s = `${sender} ${text}`;
  if (/רמי\s*לוי|rami\s*levy|ramilevy/i.test(s)) return 'ramilevy';
  return null;
}

// Stores a forwarded message. Returns { ok, code: masked, provider } or
// { ok: false, error } when no code was found.
export async function storeCode(sql, { text, code, sender = '', provider } = {}) {
  const found = code ? String(code).replace(/\D/g, '') : extractCode(text);
  if (!found || found.length < 4) return { ok: false, error: 'no code in message' };
  const prov = provider || guessProvider(text, sender);
  await sql`insert into otp_codes (provider, code, sender) values (${prov}, ${found}, ${String(sender).slice(0, 80)})`;
  await sql`delete from otp_codes where received_at < now() - interval '1 day'`;
  return { ok: true, code: found.replace(/\d(?=\d{2})/g, '•'), provider: prov };
}

// Waits for a code received after `since` (a Date) for `provider` (or one
// whose provider is unknown), polling the table. Claims it (used_at) and
// returns the digits, or null when `timeoutMs` passes. `onTick` runs every
// poll so a caller can refresh a heartbeat; `sleep` is injectable for tests.
export async function waitForCode(sql, {
  provider, since = new Date(), timeoutMs = 120_000, pollMs = 3_000, onTick = async () => {},
  sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now(),
} = {}) {
  const deadline = now() + timeoutMs;
  const floor = new Date(Math.max(since.getTime(), now() - CODE_MAX_AGE_MS));
  for (;;) {
    const rows = await sql`update otp_codes set used_at = now()
                           where id = (select id from otp_codes
                                       where used_at is null and received_at >= ${floor}
                                         and (provider is null or provider = ${provider || null})
                                       order by received_at desc limit 1)
                           returning code`;
    if (rows.length) return rows[0].code;
    if (now() >= deadline) return null;
    await onTick();
    await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
  }
}

export const otpConfigured = (env = process.env) => Boolean((env.OTP_SECRET || '').trim());
