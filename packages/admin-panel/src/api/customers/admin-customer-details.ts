import { z } from 'zod';
import { invalidPayloadError, toApiError } from '@/services/api/api-error';
import { httpClient } from '@/services/api/http-client';
import { ADMIN_CUSTOMERS_ENDPOINT } from './admin-customers';

const documentExpirySchema = z.object({
  expiresAt: z.string().nullable(),
  termless: z.boolean(),
});

const adminCustomerDetailSchema = z.object({
  id: z.string(),
  externalId: z.string().nullable(),
  createdAt: z.string(),
  documentExpiry: documentExpirySchema.nullable(),
});

const customerOnboardingSchema = z.object({
  id: z.string(),
  workflowKey: z.string(),
  workflowVersion: z.number().int().positive(),
  // Any non-empty status, as the list accepts: a status the panel does not know renders raw.
  status: z.string().min(1),
  createdAt: z.string(),
  completedAt: z.string().nullable(),
});

const customerAgreementSchema = z.object({
  key: z.string(),
  type: z.string(),
  version: z.number().int().positive(),
  acceptedAt: z.string(),
  onboardingId: z.string(),
});

const customerDataFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  value: z.unknown(),
});

const customerDataSchema = z.object({
  customerId: z.string(),
  keptData: z
    .object({ fields: z.array(customerDataFieldSchema), updatedAt: z.string() })
    .nullable(),
  onboardings: z.array(
    z.object({
      onboardingId: z.string(),
      workflowKey: z.string(),
      workflowVersion: z.number().int().positive(),
      createdAt: z.string(),
      fields: z.array(customerDataFieldSchema),
      otherData: z.record(z.string(), z.unknown()).nullable(),
      localRecordDroppedAt: z.string().nullable(),
    }),
  ),
});

/** A customer's identity-document expiry; `expiresAt` is null when the document is `termless`. */
export interface DocumentExpiry {
  expiresAt: string | null;
  termless: boolean;
}

/** One customer, as `GET /v1/admin/customers/:id` reports it. `documentExpiry` is null while unknown. */
export interface AdminCustomerDetail {
  id: string;
  externalId: string | null;
  createdAt: string;
  documentExpiry: DocumentExpiry | null;
}

/** One onboarding run of a customer. `status` is not narrowed: an unknown value shows as-is. */
export interface CustomerOnboarding {
  id: string;
  workflowKey: string;
  workflowVersion: number;
  status: string;
  createdAt: string;
  completedAt: string | null;
}

/** One accepted agreement version, with the date of that acceptance. */
export interface CustomerAgreement {
  key: string;
  type: string;
  version: number;
  acceptedAt: string;
  onboardingId: string;
}

/** One collected field; `value` is free-form JSON. */
export interface CustomerDataField {
  key: string;
  label: string;
  value: unknown;
}

/**
 * The data collected by one onboarding. `otherData` holds keys its workflow does not declare.
 * `localRecordDroppedAt` is set once the engine dropped the collected data after sending it on.
 */
export interface CustomerOnboardingData {
  onboardingId: string;
  workflowKey: string;
  workflowVersion: number;
  createdAt: string;
  fields: CustomerDataField[];
  otherData: Record<string, unknown> | null;
  localRecordDroppedAt: string | null;
}

/** The fields the Conductor keeps on the customer itself, with the time they were last written. */
export interface CustomerKeptData {
  fields: CustomerDataField[];
  updatedAt: string;
}

/**
 * A customer's collected data, newest onboarding first. Every read is audited by the engine.
 * `keptData` is null while the Conductor keeps nothing on the customer.
 */
export interface CustomerData {
  customerId: string;
  keptData: CustomerKeptData | null;
  onboardings: CustomerOnboardingData[];
}

function customerPath(customerId: string, suffix = ''): string {
  return `${ADMIN_CUSTOMERS_ENDPOINT}/${encodeURIComponent(customerId)}${suffix}`;
}

/** GETs `path` and validates the body; a failure, a 404 included, becomes an `ApiError` carrying its status. */
async function getValidated<T>(
  path: string,
  schema: z.ZodType<T>,
  malformed: string,
  label: string,
): Promise<T> {
  let response;
  try {
    response = await httpClient.get<unknown>(path);
  } catch (cause) {
    throw toApiError(cause, label);
  }

  const parsed = schema.safeParse(response.data);
  if (!parsed.success) {
    throw invalidPayloadError(malformed);
  }

  return parsed.data;
}

/** Reads one customer; an unknown or foreign id rejects with an `ApiError` of status 404. */
export function fetchAdminCustomer(customerId: string): Promise<AdminCustomerDetail> {
  return getValidated(
    customerPath(customerId),
    adminCustomerDetailSchema,
    'Response contains a malformed customer.',
    'customer',
  );
}

/** Reads every onboarding of a customer, newest first. */
export async function fetchCustomerOnboardings(customerId: string): Promise<CustomerOnboarding[]> {
  const { items } = await getValidated(
    customerPath(customerId, '/onboardings'),
    z.object({ items: z.array(customerOnboardingSchema) }),
    'Response contains a malformed customer onboarding.',
    'customer onboardings',
  );

  return items;
}

/** Reads each agreement version a customer accepted, newest acceptance first. */
export async function fetchCustomerAgreements(customerId: string): Promise<CustomerAgreement[]> {
  const { items } = await getValidated(
    customerPath(customerId, '/agreements'),
    z.object({ items: z.array(customerAgreementSchema) }),
    'Response contains a malformed customer agreement.',
    'customer agreements',
  );

  return items;
}

/** Reads the data collected about a customer. The engine writes an audit row for every call. */
export async function fetchCustomerData(customerId: string): Promise<CustomerData> {
  const data = await getValidated(
    customerPath(customerId, '/data'),
    customerDataSchema,
    'Response contains malformed customer data.',
    'customer data',
  );

  // Zod types an `unknown` property as optional; the contract always sends `value`, so state it.
  const toFields = (fields: z.infer<typeof customerDataFieldSchema>[]): CustomerDataField[] =>
    fields.map(({ key, label, value }) => ({ key, label, value }));

  return {
    customerId: data.customerId,
    keptData:
      data.keptData === null
        ? null
        : { fields: toFields(data.keptData.fields), updatedAt: data.keptData.updatedAt },
    onboardings: data.onboardings.map((onboarding) => ({
      ...onboarding,
      fields: toFields(onboarding.fields),
    })),
  };
}
