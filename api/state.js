import { sql } from '../lib/core/db.js';
import { authConfigured, authorize } from '../lib/core/auth.js';
import { count, purchase, purchaseMany, adjustMany, setThreshold, setBaseline, InventoryError } from '../lib/inventory/quantities.js';
import { readState as stateOf, touch as touchOf, addItem, setCategory, setWeight, dropItem } from '../lib/inventory/items.js';
import { seed, seedIfEmpty } from '../lib/inventory/seed.js';
import { consumeLine } from '../lib/inventory/consume.js';

// GET the state the app renders; POST one mutation, answered with the new
// state. The rules live in lib/inventory/; this file maps them onto HTTP.

const readState = () => stateOf(sql);
const touch = level => touchOf(sql, level);

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');

  if (!process.env.POSTGRES_URL) {
    return res.status(500).json({ error: 'POSTGRES_URL is not set' });
  }
  if (!authConfigured) {
    return res.status(500).json({ error: 'Supabase auth env vars are not set' });
  }

  const auth = await authorize(req);
  if (!auth.ok) return res.status(auth.status).json({ error: auth.message });

  try {
    if (req.method === 'GET') {
      await seedIfEmpty(sql);
      return res.status(200).json(await readState());
    }

    if (req.method !== 'POST') {
      res.setHeader('allow', 'GET, POST');
      return res.status(405).json({ error: 'method not allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});

    switch (body.action) {
      // Counting what's on the shelf. Under the threshold the item is on the
      // shopping list; back at it, it isn't — nothing to store.
      case 'qty': {
        const level = await count(sql, body.id, body.d);
        if (level) await touch(level);
        break;
      }
      // "I bought N of this."
      case 'bought':
        await purchase(sql, body.id, body.amount);
        break;
      // "Bought everything": [{id, amount, edited}] for the whole cart at once.
      case 'boughtAll':
        await purchaseMany(sql, body.items);
        break;
      // After cooking: "2 עגבניות, בצל, ביצים 3" typed into the search box.
      // Answers with the state plus what it took off and what it didn't find.
      case 'consume': {
        const consumed = await consumeLine(sql, body.line);
        for (const level of consumed.levels || []) await touch(level);
        return res.status(200).json({ ...(await readState()), consumed: { applied: consumed.applied, unmatched: consumed.unmatched } });
      }
      // Signed amounts on several items (the undo of a consume line).
      case 'adjust':
        for (const level of await adjustMany(sql, body.items)) await touch(level);
        break;
      case 'add': {
        const { existing } = await addItem(sql, body);
        if (existing) return res.status(409).json({ error: 'duplicate', existing, state: await readState() });
        break;
      }
      case 'setCategory':
        await setCategory(sql, body.id, body.category);
        break;
      // Edit mode: absolute values. Refused, with a message, when the baseline
      // would end up under the threshold; the count is never touched.
      case 'setMin':
        await setThreshold(sql, body.id, body.value);
        break;
      case 'setBaseline':
        await setBaseline(sql, body.id, body.value);
        break;
      case 'setWeight':
        await setWeight(sql, body.id, body.grams);
        break;
      case 'drop':
        await dropItem(sql, body.id);
        break;
      case 'reset':
        await seed(sql);
        break;
      default:
        return res.status(400).json({ error: 'unknown action' });
    }

    return res.status(200).json(await readState());
  } catch (err) {
    if (err instanceof InventoryError) {
      return res.status(err.status).json({ error: err.code, message: err.message, state: await readState().catch(() => undefined) });
    }
    // The database's own guard on the same invariants.
    if (err.code === '23514') return res.status(400).json({ error: 'constraint', message: 'הערך לא תקין: הבייסליין לא יכול להיות מתחת לסף' });
    console.error(err);
    return res.status(500).json({ error: 'database error' });
  }
}
