// Osher Ad — https://osherad.co.il
//
// The chain has no online shop and no deliveries — you buy at the branch —
// so it is priced from its official price-transparency files:
// portal username "osherad", chain 7290103152017. See pricefiles.js.
// There is nothing to sign in to: PROVIDER_OSHERAD_USER/_PASS are ignored
// (`account: false`), the chain always runs as a guest.

import { createPriceFilesProvider } from './platforms/pricefiles.js';

export default {
  ...createPriceFilesProvider({
    id: 'osherad',
    name: 'אושר עד',
    site: 'https://osherad.co.il',
    username: 'osherad',
    chainId: '7290103152017',
    cartPath: '/stores/',
  }),
  account: false,
  fulfillment: 'store',
};
