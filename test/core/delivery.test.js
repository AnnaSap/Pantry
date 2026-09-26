import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryAddress, missingDeliveryVars, addressText } from '../../lib/core/delivery.js';

test('deliveryAddress needs city, street and house', () => {
  assert.equal(deliveryAddress({}), null);
  assert.equal(deliveryAddress({ DELIVERY_CITY: 'תל אביב', DELIVERY_STREET: 'הרצל' }), null);
  assert.deepEqual(missingDeliveryVars({ DELIVERY_CITY: ' ' }), ['DELIVERY_CITY', 'DELIVERY_STREET', 'DELIVERY_HOUSE']);
});

test('deliveryAddress trims and carries the optional parts', () => {
  const a = deliveryAddress({
    DELIVERY_CITY: ' תל אביב ', DELIVERY_STREET: 'הרצל', DELIVERY_HOUSE: '12',
    DELIVERY_APARTMENT: '4', DELIVERY_FLOOR: '2',
  });
  assert.deepEqual(a, { city: 'תל אביב', street: 'הרצל', house: '12', apartment: '4', floor: '2', entrance: '', zip: '' });
  assert.equal(addressText(a), 'הרצל 12 דירה 4, תל אביב');
  assert.equal(addressText(null), '');
});
