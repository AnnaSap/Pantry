// Keshet Teamim — https://www.keshet-teamim.co.il
//
// Two sources, chosen by whether the household gave the chain an account:
//
//   guest    the official price-transparency files (portal username "keshet",
//            chain 7290785400000; see pricefiles.js). No cart, no delivery fee,
//            the shelf prices of the store nearest the address. This is the
//            only source a server can use: the shop answers every request
//            from a server with a Cloudflare challenge (verified 2026-09-26 on
//            /v2/retailers/1219/branches and /sessions alike).
//   account  the shop itself — a SelfPoint site, retailer 1219, the same
//            platform as Tiv Taam (selfpoint.js: login, the account's own
//            cart, branch and delivery fee from the address). Because of the
//            challenge it works only off Vercel: set PROVIDER_KESHETTEAMIM_RUNNER=external
//            and build the cart with `npm run order -- run <id>` from a home
//            machine; on Vercel it reports "blocked".
//
// The two sources have different product ids (a barcode in the price files,
// a SelfPoint product id in the shop), so pins made in one mode don't carry
// over to the other; automatic pins are refreshed on the next run anyway.

import { createPriceFilesProvider } from './platforms/pricefiles.js';
import { createSelfPointProvider } from './platforms/selfpoint.js';

const id = 'keshetteamim', name = 'קשת טעמים', site = 'https://www.keshet-teamim.co.il';

export const files = createPriceFilesProvider({ id, name, site, username: 'keshet', chainId: '7290785400000' });
export const shop = createSelfPointProvider({ id, name, site, retailerId: 1219 });

export default {
  ...files,
  // The registry asks for the variant matching this install's credentials.
  forMode: mode => (mode === 'account' ? shop : files),
};
