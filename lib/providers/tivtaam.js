// Tiv Taam — https://www.tivtaam.co.il — a SelfPoint shop (retailer 1062).
// The platform code and every verified call live in selfpoint.js; this file
// is the retailer's configuration.

import { createSelfPointProvider } from './platforms/selfpoint.js';

export { mapProduct, mapLine, GUEST_NOTE } from './platforms/selfpoint.js';

const provider = createSelfPointProvider({
  id: 'tivtaam',
  name: 'טיב טעם',
  site: 'https://www.tivtaam.co.il',
  retailerId: 1062,
});

export const branches = provider.branches;
export default provider;
