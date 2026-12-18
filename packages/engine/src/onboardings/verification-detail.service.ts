import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import {
  ONBOARDING_VERIFICATION_DETAIL_READ_ACTION,
  ONBOARDING_VERIFICATION_IMAGE_READ_ACTION,
} from '../audit/audit.types';
import type { ConsumerApiKey } from '../auth/consumer-api-key-verifier.port';
import { VerificationDetailUnsupportedError } from '../connectors/errors/verification-detail-unsupported.error';
import type { ConnectorAdapter } from '../connectors/ports/connector-adapter.port';
import {
  WORKFLOW_CONNECTOR_CALLBACK_EXECUTION_PORT,
  type ConnectorExecutionPort,
} from '../connectors/ports/connector-execution.port';
import type { VerificationImageContent } from '../connectors/ports/verification-detail';
import type { VerificationDetailResponseDto } from './dto/verification-detail.response.dto';
import { OnboardingNotFoundException } from './errors/onboarding-not-found.exception';
import { VerificationDetailNotFoundException } from './errors/verification-detail-not-found.exception';
import { VerificationImageNotFoundException } from './errors/verification-image-not-found.exception';
import { OnboardingsRepository } from './onboardings.repository';

/** The image ids a request may name; anything else cannot be one of the provider's and is a miss. */
export const VERIFICATION_IMAGE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** What a read needs once it is allowed: the adapter and the provider's reference to read. */
type ReadTarget = { adapter: ConnectorAdapter; connectorId: string; providerReference: string };

/**
 * What an organization's back end reads from the provider about a person in one of its
 * onboardings. Nothing the provider returns is stored here. Each read commits its audit row after
 * the ownership and reference checks and before the provider is called (ADR 0062, ADR 0077), so
 * a request refused for the key, the onboarding, a missing reference or a malformed image id leaves
 * no row and calls nobody; a connector that turns out not to serve detail answers its 404 after its
 * row. Detail never leaves without a trace.
 */
@Injectable()
export class VerificationDetailService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly onboardingsRepository: OnboardingsRepository,
    private readonly auditService: AuditService,
    @Inject(WORKFLOW_CONNECTOR_CALLBACK_EXECUTION_PORT)
    private readonly connectorExecutionPort: ConnectorExecutionPort,
  ) {}

  /**
   * The provider's current detail of the person behind the onboarding.
   *
   * @param key `null` is an unscoped call: the guard lets it through only with `ADMIN_AUTH_ENABLED=false`.
   * @throws OnboardingNotFoundException for an unknown id and for another organization's.
   * @throws VerificationDetailNotFoundException when no provider check was opened or its connector cannot read detail.
   */
  async getDetail(
    onboardingId: string,
    key: ConsumerApiKey | null,
  ): Promise<VerificationDetailResponseDto> {
    const target = await this.dataSource.transaction(async (manager) => {
      const found = await this.findTarget(manager, onboardingId, key, (adapter) =>
        adapter.readVerificationDetail === undefined ? undefined : adapter,
      );

      if (found === 'foreign') {
        throw new OnboardingNotFoundException();
      }

      if (found === undefined) {
        throw new VerificationDetailNotFoundException();
      }

      await this.auditService.logOnboardingRead(manager, {
        key,
        onboardingId,
        action: ONBOARDING_VERIFICATION_DETAIL_READ_ACTION,
      });

      return found;
    });

    try {
      const detail = await target.adapter.readVerificationDetail!(target.providerReference);

      return {
        connectorId: target.connectorId,
        readAt: new Date().toISOString(),
        identity: { ...detail.identity },
        documents: detail.documents.map((document) => ({ ...document })),
        images: detail.images.map((image) => ({ ...image })),
        screeningHits: detail.screeningHits.map((hit) => ({ ...hit })),
      };
    } catch (error) {
      if (error instanceof VerificationDetailUnsupportedError) {
        throw new VerificationDetailNotFoundException();
      }

      throw error;
    }
  }

  /**
   * The bytes of one image the provider holds for the person behind the onboarding.
   *
   * @param key `null` is an unscoped call: the guard lets it through only with `ADMIN_AUTH_ENABLED=false`.
   * @throws VerificationImageNotFoundException for every miss: an unknown or foreign onboarding,
   * no provider check, an unsupported connector, a malformed image id and an image the provider lacks.
   */
  async readImage(
    onboardingId: string,
    imageId: string,
    key: ConsumerApiKey | null,
  ): Promise<VerificationImageContent> {
    if (!VERIFICATION_IMAGE_ID_PATTERN.test(imageId)) {
      throw new VerificationImageNotFoundException();
    }

    const target = await this.dataSource.transaction(async (manager) => {
      const found = await this.findTarget(manager, onboardingId, key, (adapter) =>
        adapter.readVerificationImage === undefined ? undefined : adapter,
      );

      if (found === 'foreign' || found === undefined) {
        throw new VerificationImageNotFoundException();
      }

      await this.auditService.logOnboardingRead(manager, {
        key,
        onboardingId,
        imageId,
        action: ONBOARDING_VERIFICATION_IMAGE_READ_ACTION,
      });

      return found;
    });

    const image = await target.adapter.readVerificationImage!(
      target.providerReference,
      imageId,
    ).catch((error: unknown) => {
      if (error instanceof VerificationDetailUnsupportedError) {
        return undefined;
      }

      throw error;
    });

    if (image === undefined) {
      throw new VerificationImageNotFoundException();
    }

    return image;
  }

  /**
   * The adapter and reference to read, `'foreign'` for an onboarding the key may not see, and
   * `undefined` when there is no reference or no adapter with the capability.
   */
  private async findTarget(
    manager: EntityManager,
    onboardingId: string,
    key: ConsumerApiKey | null,
    withCapability: (adapter: ConnectorAdapter) => ConnectorAdapter | undefined,
  ): Promise<ReadTarget | 'foreign' | undefined> {
    const onboarding = await this.onboardingsRepository.findById(manager, onboardingId);

    if (!onboarding || (key !== null && onboarding.organizationId !== key.organizationId)) {
      return 'foreign';
    }

    const reference = onboarding.verificationReference;

    if (reference === null) {
      return undefined;
    }

    const found = this.findAdapter(reference.connectorId);
    const adapter = found === undefined ? undefined : withCapability(found);

    return adapter === undefined
      ? undefined
      : {
          adapter,
          connectorId: reference.connectorId,
          providerReference: reference.providerReference,
        };
  }

  /**
   * The registered adapter for a stored reference, or `undefined`. The port answers a connector it
   * cannot hand out — an id no longer registered, or one without async callbacks — by throwing
   * rather than returning nothing; for a read both mean the documented 404, not a 500.
   */
  private findAdapter(connectorId: string): ConnectorAdapter | undefined {
    try {
      return this.connectorExecutionPort.findAdapterById?.(connectorId);
    } catch {
      return undefined;
    }
  }
}
