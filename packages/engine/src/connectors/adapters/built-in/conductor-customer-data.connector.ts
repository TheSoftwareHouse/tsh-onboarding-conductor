import { Injectable } from '@nestjs/common';
import { CustomerDataCustomerMissingError } from '../../errors/customer-data-customer-missing.error';
import type {
  ConnectorAdapter,
  ConnectorExecutionInput,
  ConnectorSettingsSchema,
} from '../../ports/connector-adapter.port';
import { ConnectorExecutionResult } from '../../ports/connector-execution-result';

/**
 * Keeps the customer's mapped data in the Conductor itself. It has no settings, so it is never
 * "not configured", and it writes nothing: the payload travels back as `keptCustomerData` and the
 * submit transaction merges it into the customer, so a rolled-back submit keeps nothing.
 */
@Injectable()
export class ConductorCustomerDataConnector implements ConnectorAdapter {
  readonly name = 'conductor_customer_data';
  readonly id = 'conductor_customer_data';
  readonly type = 'customer_data_delivery' as const;

  readonly settingsSchema: ConnectorSettingsSchema = { fields: [] };

  async execute(input: ConnectorExecutionInput): Promise<ConnectorExecutionResult> {
    if (input.execution.customerId === null) {
      throw new CustomerDataCustomerMissingError(input.execution.stepName);
    }

    return ConnectorExecutionResult.accepted(undefined, undefined, undefined, input.payload);
  }
}
