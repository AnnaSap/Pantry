// How the pantry and the ordering code compare product names. Shared by the
// "after cooking" parser (inventory/consume.js), product matching
// (ordering/match.js) and the price-file search (providers/platforms/pricefiles.js).

// "עגבניות (שרי)" → "עגבניות"; extra spaces collapsed. Hebrew has no case.
export const normalizeName = s =>
  String(s || '').replace(/\([^)]*\)/g, ' ').replace(/[֑-ׇ]/g, '').replace(/\s+/g, ' ').trim();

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
