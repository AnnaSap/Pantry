// The household's delivery address, from DELIVERY_* env vars. Every provider
// resolves its own branch/area and delivery fee from this one address.

export const DELIVERY_VARS = {
  required: ['DELIVERY_CITY', 'DELIVERY_STREET', 'DELIVERY_HOUSE'],
  optional: ['DELIVERY_APARTMENT', 'DELIVERY_FLOOR', 'DELIVERY_ENTRANCE', 'DELIVERY_ZIP'],
};

const clean = v => String(v || '').replace(/\s+/g, ' ').trim();

// { city, street, house, apartment, floor, entrance, zip } or null when any
// required part is missing.
export function deliveryAddress(env = process.env) {
  const city = clean(env.DELIVERY_CITY), street = clean(env.DELIVERY_STREET), house = clean(env.DELIVERY_HOUSE);
  if (!city || !street || !house) return null;
  return {
    city, street, house,
    apartment: clean(env.DELIVERY_APARTMENT), floor: clean(env.DELIVERY_FLOOR),
    entrance: clean(env.DELIVERY_ENTRANCE), zip: clean(env.DELIVERY_ZIP),
  };
}

export const missingDeliveryVars = (env = process.env) =>
  DELIVERY_VARS.required.filter(k => !clean(env[k]));

// "הרצל 12, תל אביב" — for error messages and the run page.
export const addressText = a => a ? `${a.street} ${a.house}${a.apartment ? ' דירה ' + a.apartment : ''}, ${a.city}` : '';
