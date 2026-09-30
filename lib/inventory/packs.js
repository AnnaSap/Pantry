// Items sold in packs.
//
// The pantry counts single units (eggs, rolls); a few products come only as a
// pack of them. Every item may carry pack_size — how many pantry units one
// product holds — and this table supplies it by item name. Only eggs and
// toilet paper are bought this way (the household's word, 2026-09-30).
// db/migrations/0007_pack_size.sql carries the same numbers for existing rows;
// test/inventory/packs.test.js checks the two never drift apart.

import { normalizeName } from '../names.js';

export const DEFAULT_PACK_SIZES = [
  [['ביצים', 'ביצה'], 12],
  [['נייר טואלט'], 30],
];

const byName = new Map();
for (const [names, size] of DEFAULT_PACK_SIZES) for (const n of names) byName.set(normalizeName(n), size);

// Units in one pack of the named item, or null when it is sold one by one.
export const defaultPackSize = name => byName.get(normalizeName(name)) ?? null;

// Packs to order for `units` units, rounded UP so the order never under-buys.
// Without a pack size the units are the products.
export function toPacks(units, packSize) {
  const n = Number(units), size = Number(packSize);
  if (!(size > 1)) return n;
  return n > 0 ? Math.ceil(n / size) : 0;
}

export const packNote = (units, packSize, packs) => `${units} יח׳ → ${packs} ${packs === 1 ? 'אריזה' : 'אריזות'} של ${packSize}`;
