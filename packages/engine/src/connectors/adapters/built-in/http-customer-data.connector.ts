import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AppConfig } from '../../../config/app.config';
import { NodeEnv } from '../../../config/environment.config';
import { ConnectorSettingsService } from '../../connector-settings.service';
import { ConnectorNotConfiguredException } from '../../errors/connector-not-configured.exception';
import { CustomerDataCustomerMissingError } from '../../errors/customer-data-customer-missing.error';
import type {
  ConnectorAdapter,
  ConnectorExecutionInput,
  ConnectorSettingsSchema,
} from '../../ports/connector-adapter.port';
import { ConnectorExecutionResult } from '../../ports/connector-execution-result';
import { CustomerDataDeliveryFailedException } from '../../errors/customer-data-delivery-failed.exception';
import {
  bodyMessageId,
  OutboundSigner,
  type SignatureHeaders,
} from '../../../signing-secrets/outbound-signer';

const URL_SETTING = 'url';
const AUTHORIZATION_SETTING = 'authorizationHeader';

/**
 * Posts a customer's mapped data to the endpoint the operator set in the connector settings.
 * Only a `2xx` is an acknowledgement; every other outcome throws a value-free
 * `CustomerDataDeliveryFailedException`, never carrying the URL, a header or the response.
 */
@Injectable()
export class HttpCustomerDataConnector implements ConnectorAdapter {
  readonly name = 'http_customer_data';
  readonly id = 'http_customer_data';
  readonly type = 'customer_data_delivery' as const;

  readonly settingsSchema: ConnectorSettingsSchema = {
    fields: [
      { key: URL_SETTING, secret: false, required: true },
      { key: AUTHORIZATION_SETTING, secret: true, required: false },
    ],
  };

  private readonly timeoutMs: number;
  private readonly isProduction: boolean;

  constructor(
    private readonly connectorSettingsService: ConnectorSettingsService,
    configService: ConfigService<AppConfig, true>,
    private readonly outboundSigner: OutboundSigner,
  ) {
    this.timeoutMs = configService.getOrThrow<number>('HTTP_CONNECTOR_TIMEOUT_MS');
    this.isProduction = configService.getOrThrow<string>('NODE_ENV') === NodeEnv.PRODUCTION;
  }

  async execute(input: ConnectorExecutionInput): Promise<ConnectorExecutionResult> {
    const { organizationId, onboardingId, stepName, customerId, customerExternalId } =
      input.execution;
    const settings = await this.connectorSettingsService.resolve(this);
    const url = this.parseUrl(settings.get(URL_SETTING));
    const authorization = settings.find(AUTHORIZATION_SETTING);

    if (customerId === null) {
      throw new CustomerDataCustomerMissingError(stepName);
    }

    const idempotencyKey = `${onboardingId}:${stepName}`;
    const body = JSON.stringify({
      onboardingId,
      customerId,
      externalId: customerExternalId,
      data: input.payload,
    });
    let signatureHeaders: SignatureHeaders;
    try {
      // The idempotency key plus the body's hash: corrected data from a step that runs again must
      // not be dropped as a replay by a receiver that deduplicates on `webhook-id`.
      signatureHeaders = await this.outboundSigner.sign(
        organizationId,
        bodyMessageId(idempotencyKey, body),
        body,
      );
    } catch {
      // The decrypt layer's error is dropped on purpose: it must not reach the audit trail.
      throw new CustomerDataDeliveryFailedException('signing');
    }
    const headers = new Headers({
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
      ...signatureHeaders,
    });

    if (authorization !== undefined && authorization !== '') {
      headers.set('Authorization', authorization);
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      // A DOMException is not an `Error` in every realm, so the name is read structurally.
      const timedOut = (error as { name?: unknown } | null)?.name === 'TimeoutError';
      throw new CustomerDataDeliveryFailedException(timedOut ? 'timeout' : 'network');
    }

    if (response.status >= 200 && response.status <= 299) {
      return ConnectorExecutionResult.accepted();
    }

    throw new CustomerDataDeliveryFailedException('status', response.status);
  }

  /** Absolute http(s), no credentials, no fragment; https only in production. */
  private parseUrl(value: string): URL {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ConnectorNotConfiguredException(this.id, URL_SETTING);
    }

    const allowedProtocols = this.isProduction ? ['https:'] : ['http:', 'https:'];

    if (
      !allowedProtocols.includes(url.protocol) ||
      url.username !== '' ||
      url.password !== '' ||
      url.hash !== ''
    ) {
      throw new ConnectorNotConfiguredException(this.id, URL_SETTING);
    }

    return url;
  }
}
