// "I used 2 tomatoes, an onion and 3 eggs": one typed line, parsed and
// applied to the counts. Used by the check lists' search box (Enter).
//
//   parseLine('2 עגבניות, בצל, ביצים 3')  → [{amount: 2, name: 'עגבניות'}, {amount: 1, name: 'בצל'}, {amount: 3, name: 'ביצים'}]
//   findItem(items, 'עגבני')               → the item whose name fits best, or null
//   consumeLine(sql, line)                 → { applied: [{id, name, amount}], unmatched: ['…'] }

import { normalizeName } from './weights.js';
import { tokenize, nameTier } from './match.js';
import { adjustMany, readItems } from './inventory.js';

const norm = s => normalizeName(s).toLowerCase();

// Parts are split on commas / newlines; a part is "<n> <name>", "<name> <n>"
// or just "<name>" (= 1). "x"/"×"/"*" between the number and the name are fine.
export function parseLine(line) {
  return String(line || '').split(/[,\n;،]+/).map(p => p.trim()).filter(Boolean).map(part => {
    let m = part.match(/^(\d+)\s*[x×*]?\s*(.+)$/);
    if (m) return { amount: Number(m[1]), name: m[2].trim() };
    m = part.match(/^(.+?)\s*[x×*]?\s*(\d+)$/);
    if (m) return { amount: Number(m[2]), name: m[1].trim() };
    return { amount: 1, name: part };
  }).filter(p => p.name && p.amount > 0);
}

// The pantry item a typed name means: the exact name, else the one that
// starts with it, else the one that has every typed word, else the one that
// merely contains the text — the shortest name wins a tie.
export function findItem(items, name) {
  const q = norm(name);
  if (!q) return null;
  const by = pred => items.filter(i => pred(norm(i.name))).sort((a, b) => a.name.length - b.name.length)[0] || null;
  return by(n => n === q)
    || by(n => nameTier(n, q) >= 1)
    || by(n => { const w = new Set(tokenize(n)); return tokenize(q).every(t => w.has(t)); })
    || by(n => n.includes(q));
}

export async function consumeLine(sql, line) {
  const parts = parseLine(line);
  if (!parts.length) return { applied: [], unmatched: [] };
  const items = await readItems(sql);
  const applied = [], unmatched = [];
  for (const p of parts) {
    const it = findItem(items, p.name);
    if (!it) { unmatched.push(p.name); continue; }
    // The same item twice on a line adds up.
    const prev = applied.find(a => a.id === it.id);
    if (prev) prev.amount += p.amount; else applied.push({ id: it.id, name: it.name, amount: p.amount });
  }
  // What was actually taken off (a count never goes under zero).
  for (const a of applied) {
    const it = items.find(i => i.id === a.id);
    a.amount = Math.min(a.amount, it.qty);
  }
  const levels = await adjustMany(sql, applied.filter(a => a.amount > 0).map(a => ({ id: a.id, amount: -a.amount })));
  return { applied: applied.filter(a => a.amount > 0), unmatched, levels };
}
