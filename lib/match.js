// Choosing a product for a pantry item when nobody pinned one: search the
// chain for the item's name and take the CHEAPEST product whose name fits
// the query ("חלב 3%" → the cheapest product with both "חלב" and "3%" in its
// name). Pure functions; the search itself and the saving live in
// lib/ordering/pick.js.

import { normalizeName, aliasesOf } from './weights.js';

// Words of a name, lower-cased, punctuation dropped, "3%"/"1.5" kept whole
// (a dot survives only between digits).
export const tokenize = s => normalizeName(s).toLowerCase()
  .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
  .replace(/["'׳״,:;!?()\[\]\/\\\-–]+/g, ' ')
  .split(' ').filter(Boolean);

// How the name relates to the query as a whole: 2 = it IS the query
// ("עגבניות"), 1 = it starts with it ("לחם 500גר", "חלב 3% בבקבוק"),
// 0 = the words merely appear ("פרורי לחם", "קרקרים עגבניות").
export function nameTier(name, query) {
  const n = tokenize(name).join(' '), q = tokenize(query).join(' ');
  if (!q) return 0;
  if (n === q) return 2;
  return n.startsWith(q + ' ') ? 1 : 0;
}

// What a chain's department/category text looks like for each pantry
// category — a hint, used only when some candidates carry it.
export const CATEGORY_HINTS = {
  produce: /ירק|פיר|השוק|טרי/,
  dairy: /חלב|ביצ|מחלב|גבינ/,
  meat: /בשר|עוף|דג|הודו/,
  frozen: /קפוא|הקפא/,
  household: /ניקוי|נייר|לבית|חד.?פעמי|כביסה/,
  toiletries: /טואלט|היגיינ|רחצה|פארם|טיפוח/,
};
const categoryText = c => {
  const m = c?.meta || {};
  return [m.department, m.family, m.group, ...(Array.isArray(m.categories) ? m.categories : [])].filter(Boolean).join(' ');
};
export const inCategory = (c, category) => Boolean(CATEGORY_HINTS[category]) && CATEGORY_HINTS[category].test(categoryText(c));

// Fraction of the query's words found in the name, as whole words — "חלב"
// never matches "חלבה" or "חלבון". A token with a digit or % may also start
// a word ("1.5" fits "1.5ל").
export function matchScore(name, query) {
  const words = tokenize(name);
  const have = new Set(words);
  const toks = tokenize(query);
  if (!toks.length) return 0;
  let n = 0;
  for (const t of toks) {
    if (have.has(t) || (/[\d%]/.test(t) && words.some(w => w.startsWith(t)))) n++;
  }
  return n / toks.length;
}

// Does the chain file this product under fresh produce? So a produce item
// ("מלפפונים") prefers cucumbers over pickles when both fit the name.
export const isProduce = c => inCategory(c, 'produce');

// The queries to try for an item, most specific first: its name, then the
// other spellings a produce table knows ("מלפפונים" → "מלפפון").
export const queriesFor = name => [normalizeName(name), ...aliasesOf(name)].filter((q, i, a) => q && a.indexOf(q) === i);

// The cheapest in-stock candidate among those that fit the query best:
// most query words matched, then a name that is / starts with the query
// over one that merely contains it, then the chain's own department when it
// agrees with the pantry category — and the cheapest of what's left.
// `query` may be a list of spellings; a candidate takes its best one.
// Returns { product, considered, score } or null when nothing fits.
export function pickCheapest(candidates, query, { category } = {}) {
  const queries = (Array.isArray(query) ? query : [query]).filter(Boolean);
  const pool = (candidates || []).filter(c => c && c.inStock !== false && Number(c.price) > 0);
  if (!pool.length || !queries.length) return null;
  const scored = pool.map(c => ({
    c,
    score: Math.max(...queries.map(q => matchScore(c.name, q))),
    tier: Math.max(...queries.map(q => nameTier(c.name, q))),
  }));
  const best = Math.max(...scored.map(s => s.score));
  if (best <= 0) return null;
  let top = scored.filter(s => s.score === best);
  const tier = Math.max(...top.map(s => s.tier));
  top = top.filter(s => s.tier === tier).map(s => s.c);
  if (category) {
    const hinted = top.filter(c => inCategory(c, category));
    if (hinted.length) top = hinted;
  }
  top = top.slice().sort((a, b) => Number(a.price) - Number(b.price));
  return { product: top[0], considered: top.length, score: best };
}
