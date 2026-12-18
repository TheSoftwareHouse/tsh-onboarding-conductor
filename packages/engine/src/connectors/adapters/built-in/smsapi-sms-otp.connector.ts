import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { OtpChannelName } from '@tsh/ddl-schema';
import { AppConfig } from '../../../config/app.config';
import { ConnectorSettingsService } from '../../connector-settings.service';
import { OtpDeliveryFailedException } from '../../errors/otp-delivery-failed.exception';
import { OtpChallengesConnection } from '../../otp-challenges.connection';
import { OtpChallengesRepository } from '../../otp-challenges.repository';
import type { ConnectorSettingsSchema } from '../../ports/connector-adapter.port';
import {
  BaseOtpConnector,
  OTP_DELIVERY_OUTCOMES,
  type OtpDeliveryOutcome,
} from './otp/base-otp.connector';
import { otpSmsBody } from './otp/otp-sms-body';

/** The host a `.pl` account uses; a `.com` account sets `apiHost` to `api.smsapi.com`. */
export const SMSAPI_DEFAULT_HOST = 'api.smsapi.pl';
/**
 * SMSAPI's own hosts and nothing else — primary and backup, for `.pl` and `.com` accounts — so the
 * token is never sent to an address an operator typed by mistake.
 */
const API_HOST_PATTERN = /^api2?\.smsapi\.(pl|com)$/;
/** SMSAPI caps a sender name at 11 characters; which names exist is the account's business. */
const SENDER_NAME_PATTERN = /^.{1,11}$/;

/**
 * SMSAPI's error for a `to` it cannot send to ("No correct phone numbers"): the person has to give
 * another number. Every other code is about the account, the sender name or the request.
 */
const SMSAPI_NO_VALID_NUMBER = 13;

type SmsapiResponseBody = { readonly error?: unknown };

/**
 * One-time codes by SMS, delivered through SMSAPI's `sms.do`. Interchangeable with
 * `twilio_sms_otp`: the same channel, the same text, and the engine owns the code either way.
 */
@Injectable()
export class SmsapiSmsOtpConnector extends BaseOtpConnector {
  readonly id = 'smsapi_sms_otp';
  readonly name = 'smsapi_sms_otp';
  readonly channel: OtpChannelName = 'sms';
  readonly settingsSchema: ConnectorSettingsSchema = {
    fields: [
      { key: 'apiToken', secret: true, required: true },
      { key: 'senderName', secret: false, required: false, pattern: SENDER_NAME_PATTERN },
      { key: 'apiHost', secret: false, required: false, pattern: API_HOST_PATTERN },
    ],
  };

  constructor(
    connection: OtpChallengesConnection,
    challenges: OtpChallengesRepository,
    private readonly configService: ConfigService<AppConfig, true>,
    private readonly connectorSettingsService: ConnectorSettingsService,
  ) {
    super(connection, challenges);
  }

  protected async deliver(recipient: string, code: string): Promise<OtpDeliveryOutcome> {
    const timeoutMs = this.configService.getOrThrow<number>('OTP_SMS_TIMEOUT_MS');
    const settings = await this.connectorSettingsService.resolve(this);
    const apiToken = settings.get('apiToken');
    const senderName = settings.find('senderName');
    const apiHost = settings.find('apiHost') || SMSAPI_DEFAULT_HOST;
    // The admin API already checked the pattern; this covers a row written around it.
    if (!API_HOST_PATTERN.test(apiHost)) {
      throw new OtpDeliveryFailedException();
    }

    const body = new URLSearchParams({
      // SMSAPI takes the country code without the plus sign.
      to: recipient.replace(/^\+/, ''),
      message: otpSmsBody(code),
      format: 'json',
      encoding: 'utf-8',
    });
    // Without `from` SMSAPI uses the account's default sender name.
    if (senderName) {
      body.set('from', senderName);
    }

    const response = await fetch(`https://${apiHost}/sms.do`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    }).catch((): never => {
      throw new OtpDeliveryFailedException();
    });

    // SMSAPI does not document the HTTP status of a refusal, so the JSON `error` decides it
    // whatever the status. Reading the body also returns the connection to undici's pool.
    const responseBody = await this.findBody(response);
    if (responseBody?.error === SMSAPI_NO_VALID_NUMBER) {
      return OTP_DELIVERY_OUTCOMES.invalidRecipient;
    }
    // Delivered only on a 2xx JSON answer that names no error: SMSAPI's `error` is a number for a
    // refused message and may be a string for a refused token, and both mean nothing was sent.
    if (!response.ok || responseBody === undefined || (responseBody.error ?? null) !== null) {
      throw new OtpDeliveryFailedException();
    }

    return OTP_DELIVERY_OUTCOMES.delivered;
  }

  /** The JSON object SMSAPI answered with, if it sent one; consumes the response body either way. */
  private async findBody(response: Response): Promise<SmsapiResponseBody | undefined> {
    const responseBody: unknown = await response.json().catch(() => undefined);
    return typeof responseBody === 'object' && responseBody !== null ? responseBody : undefined;
  }
}
