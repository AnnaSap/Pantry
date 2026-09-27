// Victory — https://www.victoryonline.co.il
//
// Two sources, chosen by whether the household gave the chain an account
// (the same arrangement as keshetteamim.js):
//
//   guest    the official price-transparency files on laibcatalog.co.il
//            (Nibit's portal, chain 7290696200003; see platforms/laibcatalog.js;
//            verified end to end with the real files on 2026-09-27).
//            No cart, no delivery fee, the shelf prices of the store in the
//            address's city. The only source a server can use: the shop
//            answers every request with Cloudflare's "Attention Required"
//            403 — from a home connection in Israel too (verified 2026-09-27
//            with curl on / and /v2/retailers/1470/branches).
//   account  the shop itself — a SelfPoint site, retailer 1470 (the id comes
//            from community notes, tomer362/SuperMarketScraping, 2026-05; not
//            seen by us because of the block). Build it off-Vercel with
//            PROVIDER_VICTORY_RUNNER=browser (a Chrome the household signed
//            in to) or =external; on Vercel it reports "blocked".
//
// Product ids differ between the two (barcode in the files, SelfPoint id in
// the shop), so pins made in one mode don't carry over to the other.

import { createPriceFilesProvider } from './platforms/pricefiles.js';
import { laibcatalogSource } from './platforms/laibcatalog.js';
import { createSelfPointProvider } from './platforms/selfpoint.js';

const id = 'victory', name = 'ויקטורי', site = 'https://www.victoryonline.co.il';
export const CHAIN_ID = '7290696200003';

// Branch names from getbranches that don't say their city. Only a fallback:
// the portal's Stores file gives the real cities (seen 2026-09-27) and wins.
const TEL_AVIV = 'תל אביב - יפו';
export const CITY_HINTS = {
  'הארבעה ת"א': TEL_AVIV, 'פלורנטין': TEL_AVIV, 'דיזנגוף': TEL_AVIV, 'סיטי רוטשילד': TEL_AVIV,
  'סיטי אחד העם': TEL_AVIV, 'סיטי יהודה הלוי': TEL_AVIV, 'סיטי אלנבי': TEL_AVIV, 'סיטי מרגוזה': TEL_AVIV,
  'מלחה': 'ירושלים', 'שער העליה': 'חיפה', 'פארק אפק ר"ע': 'ראש העין',
};

export const files = createPriceFilesProvider({ id, name, site, source: laibcatalogSource({ chainId: CHAIN_ID, cityHints: CITY_HINTS }) });
export const shop = createSelfPointProvider({ id, name, site, retailerId: 1470 });

export default {
  ...files,
  // The registry asks for the variant matching this install's credentials.
  forMode: mode => (mode === 'account' ? shop : files),
};
