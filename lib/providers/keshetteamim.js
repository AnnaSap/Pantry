// Keshet Teamim — https://www.keshet-teamim.co.il
//
// The shop is a SelfPoint site (retailer 1219) behind a Cloudflare challenge
// that turns every server request away, so the chain is priced from its
// official price-transparency files instead (portal username "keshet",
// chain 7290785400000). See pricefiles.js.

import { createPriceFilesProvider } from './pricefiles.js';

export default createPriceFilesProvider({
  id: 'keshetteamim',
  name: 'קשת טעמים',
  site: 'https://www.keshet-teamim.co.il',
  username: 'keshet',
  chainId: '7290785400000',
});
