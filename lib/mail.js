// One place that talks to Resend. Used by the list emails (api/digest.js) and
// the order report (lib/ordering/report.js).

export const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const recipients = (env = process.env) =>
  (env.DIGEST_TO || '').split(',').map(s => s.trim()).filter(Boolean);

export const mailConfigured = (env = process.env) => Boolean(env.RESEND_API_KEY && recipients(env).length);

// Where links in emails point. APP_URL wins; otherwise the production deployment.
export function appUrl(env = process.env) {
  const host = env.VERCEL_PROJECT_PRODUCTION_URL;
  return env.APP_URL || (host ? 'https://' + host : '');
}

// Sends one email. Resolves { ok, status, body }; never throws on a provider
// rejection so callers decide what a failed send means for them.
export async function sendMail({ subject, text, html }, { env = process.env, fetchFn = fetch } = {}) {
  const to = recipients(env);
  if (!env.RESEND_API_KEY || !to.length) return { ok: false, status: 503, body: 'RESEND_API_KEY and DIGEST_TO must be set' };
  const res = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.DIGEST_FROM || 'Pantry <onboarding@resend.dev>', to, subject, text, html }),
  });
  const body = await res.text();
  if (!res.ok) console.error('resend', res.status, body);
  return { ok: res.ok, status: res.status, body };
}
