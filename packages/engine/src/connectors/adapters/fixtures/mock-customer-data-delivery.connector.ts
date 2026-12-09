import { Injectable } from '@nestjs/common';
import type { ConnectorAdapter, ConnectorExecutionInput } from '../../ports/connector-adapter.port';
import { ConnectorExecutionResult } from '../../ports/connector-execution-result';

export type MockDeliveredCustomerData = Readonly<{
  onboardingId: string;
  stepName: string;
  customerId: string | null;
  externalId: string | null;
  data: Readonly<Record<string, unknown>>;
}>;

/**
 * Customer-data delivery with nothing leaving the machine. Every call is kept in memory so a
 * test asserts on what the consumer's endpoint would have received, and every call is accepted.
 */
@Injectable()
export class MockCustomerDataDeliveryConnector implements ConnectorAdapter {
  readonly name = 'mock_customer_data_delivery';
  readonly id = 'mock_customer_data_delivery';
  readonly type = 'customer_data_delivery' as const;

  private readonly delivered: MockDeliveredCustomerData[] = [];

  async execute(input: ConnectorExecutionInput): Promise<ConnectorExecutionResult> {
    this.delivered.push({
      onboardingId: input.execution.onboardingId,
      stepName: input.execution.stepName,
      customerId: input.execution.customerId,
      externalId: input.execution.customerExternalId,
      data: input.payload,
    });

    return ConnectorExecutionResult.accepted();
  }

  __peekDeliveriesForTests(onboardingId?: string): readonly MockDeliveredCustomerData[] {
    return onboardingId
      ? this.delivered.filter((delivery) => delivery.onboardingId === onboardingId)
      : [...this.delivered];
  }

  __resetForTests(): void {
    this.delivered.length = 0;
  }
}
