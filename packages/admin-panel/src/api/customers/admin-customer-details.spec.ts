import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import {
  fetchAdminCustomer,
  fetchCustomerAgreements,
  fetchCustomerData,
  fetchCustomerOnboardings,
} from './admin-customer-details';
import { customerQueries } from './customer-queries';
import { ApiError } from '@/services/api/api-error';

const { mockedGet } = vi.hoisted(() => ({ mockedGet: vi.fn() }));

vi.mock('@/services/api/http-client', () => ({
  httpClient: { get: mockedGet },
}));

const ID = '11111111-1111-4111-8111-111111111111';

const ONBOARDING = {
  id: '22222222-2222-4222-8222-222222222222',
  workflowKey: 'kyc',
  workflowVersion: 2,
  status: 'approved',
  createdAt: '2026-07-01T00:00:00.000Z',
  completedAt: '2026-07-02T00:00:00.000Z',
};

const AGREEMENT = {
  key: 'terms',
  type: 'terms',
  version: 3,
  acceptedAt: '2026-07-01T10:00:00.000Z',
  onboardingId: ONBOARDING.id,
};

const KEPT_DATA = {
  fields: [{ key: 'phone', label: 'Phone', value: '+48123' }],
  updatedAt: '2026-07-03T08:00:00.000Z',
};

const DATA = {
  customerId: ID,
  keptData: null,
  onboardings: [
    {
      onboardingId: ONBOARDING.id,
      workflowKey: 'kyc',
      workflowVersion: 2,
      createdAt: '2026-07-01T00:00:00.000Z',
      fields: [
        { key: 'name', label: 'Name', value: 'Ada' },
        { key: 'address', label: 'Address', value: { city: 'Lodz' } },
        { key: 'tags', label: 'Tags', value: ['a', 'b'] },
        { key: 'middle', label: 'Middle', value: null },
      ],
      otherData: { legacy: 1 },
      localRecordDroppedAt: null,
    },
    {
      onboardingId: '33333333-3333-4333-8333-333333333333',
      workflowKey: 'kyc',
      workflowVersion: 1,
      createdAt: '2026-06-01T00:00:00.000Z',
      fields: [],
      otherData: null,
      localRecordDroppedAt: '2026-06-02T00:00:00.000Z',
    },
  ],
};

async function errorOf(promise: Promise<unknown>): Promise<ApiError> {
  return (await promise.catch((cause: unknown) => cause)) as ApiError;
}

function notFound(): AxiosError {
  const config = { headers: new AxiosHeaders() };
  const response = {
    status: 404,
    data: { code: 'CUSTOMER_NOT_FOUND' },
    statusText: 'Not Found',
    headers: {},
    config,
  } as AxiosResponse;
  return new AxiosError('Not found', 'ERR_BAD_REQUEST', config, undefined, response);
}

beforeEach(() => {
  mockedGet.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchAdminCustomer', () => {
  it('requests the customer by its encoded id and projects it', async () => {
    mockedGet.mockResolvedValueOnce({
      data: {
        id: ID,
        externalId: null,
        createdAt: '2026-07-01T00:00:00.000Z',
        documentExpiry: { expiresAt: '2030-05-01', termless: false },
        extra: 'x',
      },
    });

    await expect(fetchAdminCustomer(ID)).resolves.toEqual({
      id: ID,
      externalId: null,
      createdAt: '2026-07-01T00:00:00.000Z',
      documentExpiry: { expiresAt: '2030-05-01', termless: false },
    });
    expect(mockedGet).toHaveBeenCalledWith(`/v1/admin/customers/${ID}`);
  });

  it('keeps a termless and a null document expiry', async () => {
    const base = { id: ID, externalId: null, createdAt: '2026-07-01T00:00:00.000Z' };
    mockedGet.mockResolvedValueOnce({
      data: { ...base, documentExpiry: { expiresAt: null, termless: true } },
    });
    mockedGet.mockResolvedValueOnce({ data: { ...base, documentExpiry: null } });

    await expect(fetchAdminCustomer(ID)).resolves.toMatchObject({
      documentExpiry: { expiresAt: null, termless: true },
    });
    await expect(fetchAdminCustomer(ID)).resolves.toMatchObject({ documentExpiry: null });
  });

  it('rejects a payload without an id', async () => {
    mockedGet.mockResolvedValueOnce({ data: { externalId: null, createdAt: 'x' } });

    const error = await errorOf(fetchAdminCustomer(ID));

    expect(error.kind).toBe('invalid-payload');
  });

  it('surfaces a 404 as an ApiError with status 404, which LoadFailure reads as not found', async () => {
    mockedGet.mockRejectedValueOnce(notFound());

    const error = await errorOf(fetchAdminCustomer(ID));

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(404);
    expect(error.code).toBe('CUSTOMER_NOT_FOUND');
  });
});

describe('fetchCustomerOnboardings', () => {
  it('projects the items and keeps an unknown status', async () => {
    const unknown = { ...ONBOARDING, status: 'bogus', completedAt: null };
    mockedGet.mockResolvedValueOnce({ data: { items: [ONBOARDING, { ...unknown, extra: 1 }] } });

    await expect(fetchCustomerOnboardings(ID)).resolves.toEqual([ONBOARDING, unknown]);
    expect(mockedGet).toHaveBeenCalledWith(`/v1/admin/customers/${ID}/onboardings`);
  });

  it.each([
    ['an empty status', { items: [{ ...ONBOARDING, status: '' }] }],
    ['a missing workflow key', { items: [{ ...ONBOARDING, workflowKey: undefined }] }],
    ['a non-array items', { items: 'nope' }],
  ])('rejects %s', async (_label, data) => {
    mockedGet.mockResolvedValueOnce({ data });

    expect((await errorOf(fetchCustomerOnboardings(ID))).kind).toBe('invalid-payload');
  });

  it('surfaces a 404 with its status', async () => {
    mockedGet.mockRejectedValueOnce(notFound());

    expect((await errorOf(fetchCustomerOnboardings(ID))).status).toBe(404);
  });
});

describe('fetchCustomerAgreements', () => {
  it('projects the items', async () => {
    mockedGet.mockResolvedValueOnce({ data: { items: [{ ...AGREEMENT, extra: 1 }] } });

    await expect(fetchCustomerAgreements(ID)).resolves.toEqual([AGREEMENT]);
    expect(mockedGet).toHaveBeenCalledWith(`/v1/admin/customers/${ID}/agreements`);
  });

  it.each([
    ['a missing acceptedAt', { items: [{ ...AGREEMENT, acceptedAt: undefined }] }],
    ['a non-integer version', { items: [{ ...AGREEMENT, version: 'x' }] }],
    ['no items', {}],
  ])('rejects %s', async (_label, data) => {
    mockedGet.mockResolvedValueOnce({ data });

    expect((await errorOf(fetchCustomerAgreements(ID))).kind).toBe('invalid-payload');
  });
});

describe('fetchCustomerData', () => {
  it('keeps free-form values and a null or record otherData', async () => {
    mockedGet.mockResolvedValueOnce({ data: DATA });

    await expect(fetchCustomerData(ID)).resolves.toEqual(DATA);
    expect(mockedGet).toHaveBeenCalledWith(`/v1/admin/customers/${ID}/data`);
  });

  it('keeps the kept data fields and their update time', async () => {
    mockedGet.mockResolvedValueOnce({ data: { ...DATA, keptData: KEPT_DATA } });

    await expect(fetchCustomerData(ID)).resolves.toEqual({ ...DATA, keptData: KEPT_DATA });
  });

  it.each([
    ['an array otherData', { ...DATA, onboardings: [{ ...DATA.onboardings[0], otherData: [] }] }],
    [
      'a field without a label',
      {
        ...DATA,
        onboardings: [{ ...DATA.onboardings[0], fields: [{ key: 'k', value: 1 }] }],
      },
    ],
    [
      'a non-string localRecordDroppedAt',
      { ...DATA, onboardings: [{ ...DATA.onboardings[0], localRecordDroppedAt: 5 }] },
    ],
    ['no customerId', { keptData: null, onboardings: [] }],
    ['no keptData', { customerId: ID, onboardings: [] }],
    ['kept data without updatedAt', { ...DATA, keptData: { fields: KEPT_DATA.fields } }],
  ])('rejects %s', async (_label, data) => {
    mockedGet.mockResolvedValueOnce({ data });

    expect((await errorOf(fetchCustomerData(ID))).kind).toBe('invalid-payload');
  });

  it('surfaces a 404 with its status', async () => {
    mockedGet.mockRejectedValueOnce(notFound());

    expect((await errorOf(fetchCustomerData(ID))).status).toBe(404);
  });
});

describe('customerQueries', () => {
  it('never keeps or reuses collected data', () => {
    const options = customerQueries.data(ID);

    expect(options.gcTime).toBe(0);
    expect(options.staleTime).toBe(0);
  });

  it('keys each detail query apart, under the details prefix', () => {
    const keys = [
      customerQueries.detail(ID),
      customerQueries.onboardings(ID),
      customerQueries.agreements(ID),
      customerQueries.data(ID),
    ].map((options) => JSON.stringify(options.queryKey));

    expect(new Set(keys).size).toBe(4);
    for (const key of keys) {
      expect(key.startsWith(JSON.stringify(customerQueries.details()).slice(0, -1))).toBe(true);
    }
  });
});
