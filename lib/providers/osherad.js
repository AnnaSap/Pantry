// Osher Ad — https://osherad.co.il
//
// The chain has no online shop (deliveries are arranged by phone in a few
// areas), so it is priced from its official price-transparency files:
// portal username "osherad", chain 7290103152017. See pricefiles.js.

import { createPriceFilesProvider } from './pricefiles.js';

export default createPriceFilesProvider({
  id: 'osherad',
  name: 'אושר עד',
  site: 'https://osherad.co.il',
  username: 'osherad',
  chainId: '7290103152017',
  cartPath: '/stores/',
});
