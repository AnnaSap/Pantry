import { sql } from '../lib/core/db.js';
import { storeCode, otpConfigured } from '../lib/ordering/otp.js';

// Where the household's phone forwards verification SMSes.
//   POST /api/otp   Authorization: Bearer <OTP_SECRET>
//                   {text: "<the whole SMS>", sender?: "<who sent it>", provider?: "ramilevy"}
//                   or {code: "123456", provider?}
//   → 200 {ok:true, code:"••••56", provider}  |  422 when no code is in the text
//
// The secret is not a user session: a phone automation (MacroDroid, Tasker…)
// sends it. Nothing is ever logged but the fact that a code arrived.

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  if (!process.env.POSTGRES_URL) return res.status(500).json({ error: 'POSTGRES_URL is not set' });
  if (!otpConfigured()) return res.status(503).json({ error: 'OTP_SECRET is not set' });
  const header = String(req.headers['authorization'] || '');
  if (header !== `Bearer ${process.env.OTP_SECRET.trim()}`) return res.status(401).json({ error: 'unauthorized' });

  let body;
  try { body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {}); }
  catch { return res.status(400).json({ error: 'bad json' }); }
  try {
    const r = await storeCode(sql, {
      text: String(body.text || body.message || ''), code: body.code, sender: String(body.sender || body.from || ''),
      provider: body.provider ? String(body.provider) : undefined,
    });
    if (!r.ok) return res.status(422).json(r);
    console.log('otp: code received', r.provider || '(unknown chain)');
    return res.status(200).json(r);
  } catch (err) {
    console.error('otp', err.message);
    return res.status(500).json({ error: 'otp failed' });
  }
}
