// Units → kilograms for produce.
//
// The pantry counts units ("3 tomatoes"); supermarkets sell produce by weight.
// Every item may carry unit_weight_g — how much one pantry unit weighs — and
// this table supplies a default for common produce, by item name.
//
// Sources: USDA medium sizes and produce weight tables (measuringhow.com,
// weightofstuff.com, scaleforgram.com), rounded; Israeli sizes where they
// differ (cucumbers here are the small Beit Alpha type, not the 300 g kind).
// db/migrations/0003_ordering.sql carries the same numbers for existing rows;
// test/weights.test.js checks the two never drift apart.

export const DEFAULT_UNIT_WEIGHTS = [
  [['עגבנייה', 'עגבניה', 'עגבניות'], 130],
  [['מלפפון', 'מלפפונים'], 110],
  [['בצל', 'בצלים'], 150],
  [['לימון', 'לימונים'], 100],
  [['תפוח', 'תפוחים', 'תפוח עץ', 'תפוחי עץ'], 180],
  [['בננה', 'בננות'], 120],
  [['תפוז', 'תפוזים'], 180],
  [['קלמנטינה', 'קלמנטינות'], 80],
  [['אגס', 'אגסים'], 170],
  [['פלפל', 'פלפלים'], 150],
  [['גזר', 'גזרים'], 80],
  [['תפוח אדמה', 'תפוחי אדמה'], 170],
  [['בטטה', 'בטטות'], 250],
  [['קישוא', 'קישואים'], 200],
  [['חציל', 'חצילים'], 350],
  [['אבוקדו'], 200],
  [['שום', 'ראש שום'], 50],
  [['חסה'], 500],
  [['כרוב'], 900],
  [['כרובית'], 800],
  [['ברוקולי'], 500],
  [['אפרסק', 'אפרסקים'], 150],
  [['נקטרינה', 'נקטרינות'], 150],
  [['שזיף', 'שזיפים'], 60],
  [['קיווי'], 80],
  [['מנגו'], 350],
  [['רימון', 'רימונים'], 300],
  [['אשכולית', 'אשכוליות'], 250],
  [['מלון'], 1500],
  [['אבטיח'], 4000],
  [['ענבים'], 500],
  [['סלק'], 100],
  [['כרישה'], 250],
  [['בצל ירוק'], 80],
  [['כוסברה'], 80],
  [['פטרוזיליה'], 80],
  [['שמיר'], 80],
  [['נענע'], 80],
];

// "עגבניות (שרי)" → "עגבניות"; extra spaces collapsed. Hebrew has no case.
export const normalizeName = s =>
  String(s || '').replace(/\([^)]*\)/g, ' ').replace(/[֑-ׇ]/g, '').replace(/\s+/g, ' ').trim();

const byName = new Map();
for (const [names, grams] of DEFAULT_UNIT_WEIGHTS) for (const n of names) byName.set(normalizeName(n), grams);

// Grams for one unit of the named item, or null when the table has no entry.
// Exact name only: "עגבניות שרי" is not a tomato-sized thing.
export const defaultUnitWeight = name => byName.get(normalizeName(name)) ?? null;

// The other spellings of a produce name ("מלפפונים" → ["מלפפון"]) — what a
// supermarket may call it in its catalog.
export function aliasesOf(name) {
  const n = normalizeName(name);
  const row = DEFAULT_UNIT_WEIGHTS.find(([names]) => names.some(x => normalizeName(x) === n));
  return row ? row[0].filter(x => normalizeName(x) !== n) : [];
}

// Kilograms to order for `units` units weighing `unitWeightG` grams each,
// rounded UP to the provider's weight step so the order never under-buys.
// Returns null when the weight is unknown.
export function toKg(units, unitWeightG, stepKg = 0.1) {
  const n = Number(units), g = Number(unitWeightG), step = Number(stepKg) > 0 ? Number(stepKg) : 0.1;
  if (!(n > 0) || !(g > 0)) return null;
  const kg = (n * g) / 1000;
  const steps = Math.ceil(kg / step - 1e-9);
  return Math.round(Math.max(1, steps) * step * 1000) / 1000;
}

// "3 יח׳ × 130 ג׳ ≈ 0.4 ק"ג" — the note shown next to a weight line.
export const kgNote = (units, unitWeightG, kg) => `${units} יח׳ × ${unitWeightG} ג׳ ≈ ${kg} ק"ג`;
