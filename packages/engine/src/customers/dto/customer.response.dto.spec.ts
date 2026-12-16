import type { CustomerEntity } from '../entity/customer.entity';
import { toCustomerResponse } from './customer.response.dto';

function customer(documentExpiry: CustomerEntity['documentExpiry']): CustomerEntity {
  return {
    id: 'c-1',
    externalId: null,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    documentExpiry,
  } as CustomerEntity;
}

describe('toCustomerResponse documentExpiry', () => {
  it('is null when none is recorded', () => {
    expect(toCustomerResponse(customer(null)).documentExpiry).toBeNull();
  });

  it('reports a dated expiry', () => {
    expect(
      toCustomerResponse(customer({ expiresAt: '2030-05-01T00:00:00.000Z' })).documentExpiry,
    ).toEqual({ expiresAt: '2030-05-01T00:00:00.000Z', termless: false });
  });

  it('reports a termless document', () => {
    expect(toCustomerResponse(customer({ termless: true })).documentExpiry).toEqual({
      expiresAt: null,
      termless: true,
    });
  });
});
