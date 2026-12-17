import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';
import { AuditService } from '../audit/audit.service';
import type { ConsumerApiKey } from '../auth/consumer-api-key-verifier.port';
import {
  KYC_CUSTOMER_MESSAGE_FIELD,
  KYC_OUTCOMES,
  KYC_OUTCOMES_WITH_REASONS,
  KYC_OUTCOME_FIELD,
  KYC_REASON_CODES_FIELD,
} from '../connectors/adapters/built-in/kyc/kyc-contract';
import { OBJECT_STORAGE_PORT, type ObjectStoragePort } from '../storage/object-storage.port';
import { isWorkflowDefinitionUnavailable } from '../workflows/errors/is-workflow-definition-unavailable';
import { WorkflowRegistryService } from '../workflows/workflow-registry.service';
import { projectCollectedData } from './domain/collected-data-fields';
import type {
  OnboardingResultDocumentResponseDto,
  OnboardingResultResponseDto,
  OnboardingResultVerdictResponseDto,
} from './dto/onboarding-result.response.dto';
import type { OnboardingDocumentEntity } from './entity/onboarding-document.entity';
import type { OnboardingEntity } from './entity/onboarding.entity';
import { DocumentNotFoundException } from './errors/document-not-found.exception';
import { OnboardingNotFoundException } from './errors/onboarding-not-found.exception';
import { OnboardingDocumentsRepository } from './onboarding-documents.repository';
import { OnboardingTransitionsService } from './onboarding-transitions.service';
import { OnboardingsRepository } from './onboardings.repository';

/** A document the route may serve: every field the byte read needs is known and non-empty. */
type ReadableDocument = {
  finalObjectKey: string;
  verifiedEtag: string;
  verifiedSizeBytes: number;
  contentType: string;
};

/**
 * What an organization's back end reads about one of its onboardings with its API key: the result
 * and the documents. Every read is audited under the key's label, in the read's own transaction
 * and before anything is projected or any byte is read, so a read nobody can trace never returns
 * data (ADR 0062).
 */
@Injectable()
export class OnboardingResultService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly onboardingsRepository: OnboardingsRepository,
    private readonly onboardingDocumentsRepository: OnboardingDocumentsRepository,
    private readonly onboardingTransitionsService: OnboardingTransitionsService,
    private readonly auditService: AuditService,
    private readonly workflowRegistryService: WorkflowRegistryService,
    @Inject(OBJECT_STORAGE_PORT) private readonly objectStorage: ObjectStoragePort,
  ) {}

  /**
   * The status, steps, submitted data, documents and verdict of an onboarding. Once the local
   * record was dropped only the essentials remain, and the answer says so.
   *
   * @param key `null` is an unscoped call: the guard lets it through only with `ADMIN_AUTH_ENABLED=false`.
   * @throws OnboardingNotFoundException for an unknown id and for another organization's.
   */
  async getResult(
    onboardingId: string,
    key: ConsumerApiKey | null,
  ): Promise<OnboardingResultResponseDto> {
    return this.dataSource.transaction(async (manager) => {
      const onboarding = await this.onboardingsRepository.findById(manager, onboardingId);

      if (!onboarding || !this.belongsTo(onboarding, key)) {
        throw new OnboardingNotFoundException();
      }

      await this.auditService.logOnboardingRead(manager, { key, onboardingId });

      const steps = await this.onboardingTransitionsService.describeTransitions(
        manager,
        onboarding,
      );
      const dropped = onboarding.localRecordDroppedAt !== null;

      return {
        onboardingId: onboarding.id,
        workflowId: onboarding.getWorkflowKey(),
        workflowVersion: onboarding.getWorkflowVersionNumber(),
        status: onboarding.status,
        currentStep: onboarding.currentStep,
        createdAt: onboarding.createdAt.toISOString(),
        updatedAt: onboarding.updatedAt.toISOString(),
        completedAt: onboarding.completedAt?.toISOString() ?? null,
        customerId: onboarding.customerId,
        businessId: onboarding.businessId,
        rejectionReason: onboarding.rejectionReason,
        localRecordDropped: dropped,
        localRecordDroppedAt: onboarding.localRecordDroppedAt?.toISOString() ?? null,
        steps: { items: steps.items, truncated: steps.meta.truncated },
        data: dropped
          ? null
          : projectCollectedData(
              onboarding.context,
              await this.resolveDefinition(manager, onboarding),
            ),
        documents: dropped ? [] : await this.listDocuments(manager, onboarding),
        verdict: dropped ? null : this.readVerdict(onboarding.context),
      };
    });
  }

  /**
   * The bytes of one completed document, for the onboarding it belongs to. The audit row is
   * written and committed before the object store is touched.
   *
   * @param key `null` is an unscoped call: the guard lets it through only with `ADMIN_AUTH_ENABLED=false`.
   * @throws DocumentNotFoundException for every document that cannot be served: an unknown or
   * foreign onboarding, one whose local record was dropped, an unknown or another onboarding's
   * document, and one that is not completed, erased or without a final object.
   */
  async readDocument(
    onboardingId: string,
    documentId: string,
    key: ConsumerApiKey | null,
  ): Promise<{ content: Buffer; contentType: string }> {
    const document = await this.dataSource.transaction(async (manager) => {
      const onboarding = await this.onboardingsRepository.findById(manager, onboardingId);
      const found = await this.onboardingDocumentsRepository.findById(manager, documentId);
      // A dropped onboarding is refused even when the document row is not erased: a failed object
      // delete leaves `erasedAt` null while the bytes still exist, and they must not be served.
      const readable =
        onboarding &&
        this.belongsTo(onboarding, key) &&
        onboarding.localRecordDroppedAt === null &&
        found?.onboardingId === onboarding.id
          ? this.toReadable(found)
          : undefined;

      if (!readable) {
        throw new DocumentNotFoundException();
      }

      await this.auditService.logOnboardingRead(manager, { key, onboardingId, documentId });

      return readable;
    });

    const content = await this.objectStorage.readObject({
      objectKey: document.finalObjectKey,
      expectedEtag: document.verifiedEtag,
      maxBytes: document.verifiedSizeBytes,
    });

    return { content, contentType: document.contentType };
  }

  /** `key === null` means auth is off, so the call is unscoped. */
  private belongsTo(onboarding: OnboardingEntity, key: ConsumerApiKey | null): boolean {
    return key === null || onboarding.organizationId === key.organizationId;
  }

  /** The "readable document" rule of the connectors' document resolver, kept in step with it. */
  private toReadable(document: OnboardingDocumentEntity): ReadableDocument | undefined {
    const finalObjectKey = document.finalObjectKey?.trim();
    const verifiedEtag = document.verifiedEtag?.trim();
    const verifiedSizeBytes = document.verifiedSizeBytes;
    const contentType = (document.verifiedContentType ?? document.requestedContentType)?.trim();

    if (
      document.status !== 'completed' ||
      document.erasedAt !== null ||
      !finalObjectKey ||
      !verifiedEtag ||
      !contentType ||
      typeof verifiedSizeBytes !== 'number' ||
      !Number.isSafeInteger(verifiedSizeBytes) ||
      verifiedSizeBytes <= 0
    ) {
      return undefined;
    }

    return { finalObjectKey, verifiedEtag, verifiedSizeBytes, contentType };
  }

  /** The documents the document route can return: completed and not erased. */
  private async listDocuments(
    manager: EntityManager,
    onboarding: OnboardingEntity,
  ): Promise<OnboardingResultDocumentResponseDto[]> {
    const documents = await this.onboardingDocumentsRepository.listByOnboarding(
      manager,
      onboarding.id,
    );

    return documents.flatMap((document) => {
      const readable = this.toReadable(document);

      return readable === undefined || document.completedAt === null
        ? []
        : [
            {
              documentId: document.id,
              stepName: document.stepName,
              fieldName: document.fieldName,
              contentType: readable.contentType,
              sizeBytes: readable.verifiedSizeBytes,
              completedAt: document.completedAt.toISOString(),
            },
          ];
    });
  }

  /**
   * The KYC callback contract's keys of the context; `null` while no check reported an outcome.
   * Reasons are read only for an outcome that writes them: a `verified` or `human_review` callback
   * writes the outcome alone, and the context merge keeps an earlier `retry`'s reasons beside it.
   */
  private readVerdict(context: Record<string, unknown>): OnboardingResultVerdictResponseDto | null {
    const outcome = KYC_OUTCOMES.find((candidate) => candidate === context[KYC_OUTCOME_FIELD]);

    if (outcome === undefined) {
      return null;
    }

    if (!KYC_OUTCOMES_WITH_REASONS.some((candidate) => candidate === outcome)) {
      return { outcome, reasonCodes: [], customerMessage: null };
    }

    const reasonCodes = context[KYC_REASON_CODES_FIELD];
    const customerMessage = context[KYC_CUSTOMER_MESSAGE_FIELD];

    return {
      outcome,
      reasonCodes: Array.isArray(reasonCodes)
        ? reasonCodes.filter((code): code is string => typeof code === 'string')
        : [],
      customerMessage: typeof customerMessage === 'string' ? customerMessage : null,
    };
  }

  /**
   * `null` when the definition is outside the active scopes, as the customer data read treats it.
   * Read on the transaction's manager: a second pool connection taken while this read holds one
   * deadlocks the pool once enough reads run at the same time.
   */
  private async resolveDefinition(
    manager: EntityManager,
    onboarding: OnboardingEntity,
  ): Promise<NormalizedWorkflowDefinition | null> {
    try {
      return await this.workflowRegistryService.getDefinitionForAdmin(
        onboarding.getWorkflowKey(),
        onboarding.getWorkflowVersionNumber(),
        manager,
      );
    } catch (error: unknown) {
      if (!isWorkflowDefinitionUnavailable(error)) {
        throw error;
      }

      return null;
    }
  }
}
