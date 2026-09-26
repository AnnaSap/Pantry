// A fetch stub that answers by URL substring and records what was asked.
export const stub = (routes, calls = []) => async (url, init) => {
  const u = String(url);
  calls.push({ url: u, init });
  const hit = routes.find(([k]) => u.includes(k));
  if (!hit) return { ok: false, status: 404, text: async () => 'no route for ' + u };
  const body = typeof hit[1] === 'function' ? hit[1](u, init) : hit[1];
  return { ok: true, status: 200, text: async () => JSON.stringify(body) };
};
