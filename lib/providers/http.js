// The one HTTP helper every provider uses: JSON in, JSON out, a browser-like
// User-Agent, a timeout, and errors that say which provider and call failed
// without ever echoing a request body (bodies can hold credentials).

export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

export class ProviderError extends Error {
  constructor(provider, message, { code = 'provider', status, cause } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.code = code;
    this.status = status;
    this.cause = cause;
  }
}

// Query params go the way AngularJS sends them, which SelfPoint's API expects:
// arrays as repeated keys (`deliveryTypeId=1&deliveryTypeId=5`), objects as
// JSON (`filters={"must":…}`). A 3xx answer that carries JSON counts as
// success (the area lookup answers 303 with the area in the body).
export async function jsonFetch(url, {
  method = 'GET', headers = {}, body, query, timeoutMs = 20000, fetchFn = fetch, label = '',
} = {}) {
  const u = new URL(url);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) { for (const x of v) u.searchParams.append(k, String(x)); continue; }
      u.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    }
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(u, {
      method,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'application/json, text/plain, */*',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      redirect: 'follow',
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    // A bot-protection page instead of an answer: the site won't talk to a
    // server. Callers show it as such (and can run that chain elsewhere).
    if (isBlockedPage(res.status, text)) {
      const b = new Error(`${label || method + ' ' + u.pathname}: האתר חוסם גישה משרתים (${blockedBy(text)}) — אפשר להריץ את הספק הזה ממחשב ביתי (PROVIDER_<ID>_RUNNER=external)`);
      b.code = 'blocked'; b.status = res.status;
      throw b;
    }
    if (!res.ok && !(res.status < 400 && data !== null)) {
      const e = new Error(`${label || method + ' ' + u.pathname} → HTTP ${res.status}${text ? ': ' + text.slice(0, 200) : ''}`);
      e.status = res.status; e.data = data;
      throw e;
    }
    return data;
  } catch (e) {
    if (e.name === 'AbortError') {
      const t = new Error(`${label || method + ' ' + u.pathname} timed out after ${timeoutMs} ms`);
      t.code = 'timeout';
      throw t;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const BLOCK_SIGNS = [
  [/Just a moment\.\.\.|cf-mitigated|challenge-platform|__cf_chl|Attention Required! \| Cloudflare|cf-error-details/i, 'Cloudflare'],
  [/Unauthorized Request Blocked|Unauthorized Activity Detected/i, 'WAF'],
  [/_Incapsula_Resource|Incapsula incident/i, 'Imperva'],
  [/Access Denied.{0,40}akamai|Reference&#32;#\d+\.\w+/i, 'Akamai'],
];
export const isBlockedPage = (status, text) => (status === 403 || status === 503 || status === 429 || status === 200) &&
  typeof text === 'string' && /<html/i.test(text.slice(0, 300)) && BLOCK_SIGNS.some(([re]) => re.test(text));
const blockedBy = text => (BLOCK_SIGNS.find(([re]) => re.test(text)) || [null, 'bot protection'])[1];

// Money as the providers send it: a number, or null when absent/unparseable.
export const money = v => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? Number(v.replace(/[^\d.-]/g, '')) : Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
};
