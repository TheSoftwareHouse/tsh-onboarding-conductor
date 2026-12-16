/**
 * Why a delivery of customer data did not reach its destination: no answer in time, no connection,
 * or an answer that was not a success. Value-free, so it is safe in the audit trail.
 */
export const CUSTOMER_DATA_DELIVERY_FAILURE_REASONS = ['timeout', 'network', 'status'] as const;

export type CustomerDataDeliveryFailureReason =
  (typeof CUSTOMER_DATA_DELIVERY_FAILURE_REASONS)[number];

/** One acknowledged delivery, as the executor reports it for the submit to record. */
export type CustomerDataDelivery = Readonly<{
  connectorName: string;
  connectorId: string;
  deliveredAt: Date;
  /** What the adapter asked the Conductor to keep; never audited, never in `metadata`. */
  keptData?: Readonly<Record<string, unknown>>;
}>;
