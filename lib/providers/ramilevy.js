// Rami Levy — https://www.rami-levy.co.il
//
// v1 supports the catalog only (the pin screen). Signing in needs an SMS code
// (www-api.rami-levy.co.il/api/v2/site/auth/login + phone/email OTP), which the
// next version will receive from the phone; until then login()/setCart() throw
// { code: 'needs_2fa' } and a run marks this provider "skipped".
//
// Verified 2026-09-26: POST https://www.rami-levy.co.il/api/catalog
// {q, store, aggs:1} answers without any session → {data:[{id, name, barcode,
// price:{price}, department, available_in:[storeIds], unit, multiplication}]}.
// Cart (for v2): POST https://www.rami-levy.co.il/api/v2/cart
// {store, isClub:0, supplyAt, items:{productId: qty}, meta:null} with
// Authorization: Bearer <token> and ecomtoken headers; the response carries a
// delivery-fee line (is_delivery). The site sits behind Cloudflare, which may
// reject Vercel's foreign IPs — hence PROVIDER_RAMILEVY_RUNNER=external.

import { jsonFetch, money, ProviderError } from './http.js';

const ID = 'ramilevy';
const SITE = 'https://www.rami-levy.co.il';
const CATALOG = `${SITE}/api/catalog`;
// A Tel Aviv store; the store that serves the address comes with v2's login.
const DEFAULT_STORE = 331;

const needs2fa = () => new ProviderError(ID, 'רמי לוי דורש אימות SMS — נתמך בגרסה הבאה', { code: 'needs_2fa' });

export function mapProduct(p, store) {
  const unit = String(p.unit || '');
  const weighed = /ק["״]?ג|קילו|\bkg\b/i.test(unit);
  return {
    productId: String(p.id),
    name: String(p.name || '').replace(/\s+/g, ' ').trim(),
    price: money(p.price?.price),
    inStock: Array.isArray(p.available_in) ? p.available_in.includes(Number(store)) : true,
    soldBy: weighed ? 'weight' : 'unit',
    weightStepKg: weighed ? 0.1 : null,
    meta: {
      barcode: p.barcode ?? null, department: p.department?.name ?? null,
      unit: unit || null, multiplication: p.multiplication ?? null, store: Number(store),
    },
  };
}

export default {
  id: ID,
  name: 'רמי לוי',
  site: SITE,
  cartUrl: () => `${SITE}/he/cart`,

  async resolveDelivery() {
    return { branchId: String(DEFAULT_STORE), branchName: `סניף ${DEFAULT_STORE}`, areaId: null };
  },

  async search(q, { limit = 20, delivery, fetchFn } = {}) {
    const store = delivery?.branchId || DEFAULT_STORE;
    const d = await jsonFetch(CATALOG, {
      method: 'POST', body: { q, store: String(store), aggs: 1 }, fetchFn, label: 'rami levy catalog',
    });
    return (d?.data || []).slice(0, limit).map(p => mapProduct(p, store));
  },

  async login() { throw needs2fa(); },
  async setCart() { throw needs2fa(); },
};
