import { LOCAL_RECORD_VALUES, type LocalRecord } from '../../customers/local-record';
import {
  CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE,
  type CompiledWorkflowStep,
} from '../../workflow-contract';
import {
  asConfigObject,
  buildFailurePolicy,
  connectorBindingSchema,
  readConnectorBinding,
  type StepConnectorBinding,
  type StepConnectorSlot,
} from '../step-config.utils';
import {
  compileSingleOutcomeStep,
  SINGLE_OUTCOME_PORTS,
  SINGLE_STEP_KEYS,
} from '../step-compile.utils';
import type {
  JsonSchemaFragment,
  StepFieldMap,
  WorkflowStepCompilationContext,
  WorkflowStepPort,
  StepPublication,
  WorkflowStepTypeDefinition,
} from '../step-type.port';

/**
 * The slot: any `customer_data_delivery` adapter takes the same mapped payload, and
 * `http_customer_data` fills it unless another is named. The author adds the mapping, which is this step's whole meaning, and may add
 * the adapter's own `config`, handed through unread.
 */
const CUSTOMER_DATA_DELIVERY_SLOT: StepConnectorSlot = {
  types: [CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE],
  defaultId: 'http_customer_data',
  extras: 'all',
};

export type SendCustomerDataStepConfig = {
  readonly connector: StepConnectorBinding;
  /** Whether the local record is kept after sending. Absent: the organization's default applies. */
  readonly localRecord?: LocalRecord;
};

/**
 * Sending the customer's collected data to the client's own system. Collects nothing: the client
 * submits it with `{}`, and what is sent is exactly the explicit `fieldMapping`, a payload key to a
 * persisted field of a dominating predecessor.
 */
export const sendCustomerDataStepTypeDefinition = {
  type: 'send-customer-data',
  category: 'integrate',
  connectorSlot: CUSTOMER_DATA_DELIVERY_SLOT,
  buildConfigSchema(): JsonSchemaFragment {
    return {
      type: 'object',
      additionalProperties: false,
      required: ['connector'],
      properties: {
        connector: connectorBindingSchema(CUSTOMER_DATA_DELIVERY_SLOT),
        localRecord: {
          enum: [...LOCAL_RECORD_VALUES],
          description: 'Keep the full local record or only the essentials after sending',
        },
      },
    };
  },
  parseConfig(config, fail): SendCustomerDataStepConfig {
    const source = asConfigObject(config, fail);
    const connector = readConnectorBinding(source.connector, CUSTOMER_DATA_DELIVERY_SLOT, fail);

    if (Object.keys(connector.fieldMapping).length === 0) {
      fail('INVALID_VALUE');
    }

    if (
      source.localRecord !== undefined &&
      !LOCAL_RECORD_VALUES.includes(source.localRecord as LocalRecord)
    ) {
      fail('INVALID_VALUE');
    }

    return source.localRecord === undefined
      ? { connector }
      : { connector, localRecord: source.localRecord as LocalRecord };
  },
  publish(config): StepPublication {
    return config.localRecord === undefined ? {} : { localRecord: config.localRecord };
  },
  listPorts(): readonly WorkflowStepPort[] {
    return SINGLE_OUTCOME_PORTS;
  },
  listSubStepKeys(): readonly (string | null)[] {
    return SINGLE_STEP_KEYS;
  },
  buildFields(): StepFieldMap {
    return {};
  },
  compile(
    context: WorkflowStepCompilationContext<SendCustomerDataStepConfig>,
  ): CompiledWorkflowStep[] {
    const { connector } = context.config;
    const [step] = compileSingleOutcomeStep(context);

    return [
      {
        ...step,
        connectors: [
          {
            name: connector.name,
            id: connector.id,
            type: connector.type,
            order: 1,
            fieldMapping: { ...connector.fieldMapping },
            ...(Object.keys(connector.config).length === 0
              ? {}
              : { config: { ...connector.config } }),
            ...buildFailurePolicy(connector, (entry) => ({
              fieldMapping: { ...(entry.fieldMapping ?? connector.fieldMapping) },
              config: entry.config,
            })),
          },
        ],
      },
    ];
  },
} as const satisfies WorkflowStepTypeDefinition<SendCustomerDataStepConfig>;
