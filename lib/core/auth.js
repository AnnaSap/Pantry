import { createClient } from '@supabase/supabase-js';

// Used only to ask Supabase "who does this access token belong to?" — the
// public-facing project key is enough for that (it never authorizes access
// to anyone else's data). The tables are only ever touched through `sql`
// above, never through this client.
const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
export const authConfigured = Boolean(process.env.SUPABASE_URL && supabaseKey);
const authClient = authConfigured ? createClient(process.env.SUPABASE_URL, supabaseKey) : null;

// Verifies the bearer token with Supabase Auth. Any user that exists in the
// Supabase project is a household member — sign-ups are disabled there, so
// accounts only exist for people who were invited from the dashboard.
export async function authorize(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return { status: 401, message: 'not signed in' };

  const { data, error } = await authClient.auth.getUser(token);
  if (error || !data?.user) return { status: 401, message: 'session expired' };
  return { ok: true, email: data.user.email || '' };
}
