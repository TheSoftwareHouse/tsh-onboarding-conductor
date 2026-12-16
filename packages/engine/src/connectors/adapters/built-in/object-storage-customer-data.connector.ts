import { Inject, Injectable } from '@nestjs/common';
import type { NormalizedWorkflowConnectorFallback } from '@tsh/ddl-schema';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/app.config';
import { OBJECT_STORAGE_PORT, type ObjectStoragePort } from '../../../storage/object-storage.port';
import { ObjectStorageWriteError } from '../../../storage/errors/object-storage-write.error';
import { ConnectorSettingsService } from '../../connector-settings.service';
import { ConnectorNotConfiguredException } from '../../errors/connector-not-configured.exception';
import { CustomerDataCustomerMissingError } from '../../errors/customer-data-customer-missing.error';
import { CustomerDataDeliveryFailedException } from '../../errors/customer-data-delivery-failed.exception';
import type {
  ConnectorAdapter,
  ConnectorExecutionInput,
  ConnectorSettingsSchema,
} from '../../ports/connector-adapter.port';
import { ConnectorExecutionResult } from '../../ports/connector-execution-result';
import {
  CSV_ENVELOPE_COLUMNS,
  buildCustomerDataObjectKey,
  parseBucket,
  parsePrefix,
  serializeCustomerDataCsv,
  serializeCustomerDataJson,
  type CustomerDataFormat,
} from './customer-data-file';

const BUCKET_SETTING = 'bucket';
const PREFIX_SETTING = 'prefix';
const FORMAT_CONFIG_KEY = 'format';

const CONTENT_TYPES: Record<CustomerDataFormat, string> = {
  json: 'application/json',
  csv: 'text/csv; charset=utf-8',
};

/** A `send-customer-data` binding of `object_storage_customer_data` lacks a valid `config.format`. */
export class CustomerDataFormatInvalidError extends Error {
  constructor(connectorId: string, value: unknown) {
    super(
      `Invalid ${connectorId} connector declaration: config.${FORMAT_CONFIG_KEY}=${String(value)} is not supported`,
    );
    this.name = 'CustomerDataFormatInvalidError';
  }
}

/** A CSV binding maps a payload key onto one of the envelope's own column names. */
export class CustomerDataCsvColumnClashError extends Error {
  constructor(connectorId: string, key: string) {
    super(
      `Invalid ${connectorId} connector declaration: fieldMapping key ${key} clashes with a CSV envelope column`,
    );
    this.name = 'CustomerDataCsvColumnClashError';
  }
}

const isFormat = (value: unknown): value is CustomerDataFormat =>
  value === 'json' || value === 'csv';

/**
 * Writes a customer's mapped data as one JSON or CSV object to the bucket and prefix the operator
 * set in the connector settings. Every failure throws a value-free
 * `CustomerDataDeliveryFailedException`, never carrying the bucket, the key or the storage error.
 */
@Injectable()
export class ObjectStorageCustomerDataConnector implements ConnectorAdapter {
  readonly name = 'object_storage_customer_data';
  readonly id = 'object_storage_customer_data';
  readonly type = 'customer_data_delivery' as const;

  readonly settingsSchema: ConnectorSettingsSchema = {
    fields: [
      { key: BUCKET_SETTING, secret: false, required: true },
      { key: PREFIX_SETTING, secret: false, required: false },
    ],
  };

  private readonly timeoutMs: number;
  private readonly engineBucket: string;

  constructor(
    @Inject(OBJECT_STORAGE_PORT) private readonly objectStoragePort: ObjectStoragePort,
    private readonly connectorSettingsService: ConnectorSettingsService,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.timeoutMs = configService.getOrThrow<number>('HTTP_CONNECTOR_TIMEOUT_MS');
    this.engineBucket = configService.getOrThrow<string>('STORAGE_S3_BUCKET');
  }

  validateDeclaration(declaration: NormalizedWorkflowConnectorFallback): void {
    const format = this.parseFormat(declaration.config);

    if (format === 'csv') {
      const keys = [
        ...Object.keys(declaration.fieldMapping ?? {}),
        ...Object.keys(declaration.optionalFieldMapping ?? {}),
      ];
      const clash = keys.find((key) => CSV_ENVELOPE_COLUMNS.includes(key));

      if (clash !== undefined) {
        throw new CustomerDataCsvColumnClashError(this.id, clash);
      }
    }
  }

  async execute(input: ConnectorExecutionInput): Promise<ConnectorExecutionResult> {
    const { onboardingId, stepName, customerId, customerExternalId } = input.execution;
    const format = this.parseFormat(input.declaration.config);
    const settings = await this.connectorSettingsService.resolve(this);

    const bucket = parseBucket(settings.get(BUCKET_SETTING));

    if (bucket === undefined) {
      throw new ConnectorNotConfiguredException(this.id, BUCKET_SETTING);
    }

    const prefix = parsePrefix(settings.find(PREFIX_SETTING), this.engineBucket, bucket);

    if (prefix === undefined) {
      throw new ConnectorNotConfiguredException(this.id, PREFIX_SETTING);
    }

    if (customerId === null) {
      throw new CustomerDataCustomerMissingError(stepName);
    }

    const envelope = {
      onboardingId,
      customerId,
      externalId: customerExternalId,
      data: input.payload,
    };

    try {
      await this.objectStoragePort.writeObject({
        bucket,
        objectKey: buildCustomerDataObjectKey({
          prefix,
          customerId,
          onboardingId,
          stepName,
          format,
        }),
        body:
          format === 'json'
            ? serializeCustomerDataJson(envelope)
            : serializeCustomerDataCsv(envelope),
        contentType: CONTENT_TYPES[format],
        timeoutMs: this.timeoutMs,
      });
    } catch (error) {
      // Anything but the port's typed error is an unexpected fault; it is reported as `network`
      // so that no storage message leaves this adapter.
      if (error instanceof ObjectStorageWriteError) {
        throw new CustomerDataDeliveryFailedException(error.kind, error.httpStatus);
      }

      throw new CustomerDataDeliveryFailedException('network');
    }

    return ConnectorExecutionResult.accepted();
  }

  private parseFormat(config: Record<string, unknown> | undefined): CustomerDataFormat {
    const format = config?.[FORMAT_CONFIG_KEY];

    if (!isFormat(format)) {
      throw new CustomerDataFormatInvalidError(this.id, format);
    }

    return format;
  }
}
