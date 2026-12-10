import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { CustomerDataDeliveriesRepository } from '../customers/customer-data-deliveries.repository';
import { OBJECT_STORAGE_PORT, type ObjectStoragePort } from '../storage/object-storage.port';
import { OnboardingEntity } from './entity/onboarding.entity';
import { OnboardingDocumentsRepository } from './onboarding-documents.repository';

/**
 * Drops an onboarding's local record once it has finished, when any of its sends chose to keep
 * only the essentials (ADR 0065). The drop is two phases: the row part joins the finishing
 * transaction, and the objects are erased after it commits, as an object delete cannot be rolled
 * back.
 */
@Injectable()
export class LocalRecordDropService {
  private readonly logger = new Logger(LocalRecordDropService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly auditService: AuditService,
    private readonly customerDataDeliveriesRepository: CustomerDataDeliveriesRepository,
    private readonly onboardingDocumentsRepository: OnboardingDocumentsRepository,
    @Inject(OBJECT_STORAGE_PORT) private readonly objectStorage: ObjectStoragePort,
  ) {}

  /**
   * Clears the onboarding's context and stamps the drop, and files the audit row, on the caller's
   * manager. Must be the last write of the transaction, and the caller persists the onboarding
   * afterwards: earlier writes still read the context. Returns whether the record was dropped.
   */
  async dropIfDue(manager: EntityManager, onboarding: OnboardingEntity): Promise<boolean> {
    if (onboarding.completedAt === null) {
      return false;
    }

    if (
      !(await this.customerDataDeliveriesRepository.hasEssentialsDelivery(manager, onboarding.id))
    ) {
      return false;
    }

    const documents = await this.onboardingDocumentsRepository.listByOnboarding(
      manager,
      onboarding.id,
    );

    onboarding.context = {};
    onboarding.localRecordDroppedAt = new Date();

    await this.auditService.logLocalRecordDropped(manager, {
      resourceId: onboarding.id,
      metadata: { documentCount: documents.length },
    });

    return true;
  }

  /**
   * Deletes the objects of every document not yet erased, after the drop has committed. A failure
   * on one document is audited and leaves it unerased, the backlog a retry would pick up; it never
   * reaches the caller.
   */
  async eraseDocuments(onboardingId: string): Promise<void> {
    try {
      const documents = await this.onboardingDocumentsRepository.listByOnboarding(
        this.dataSource.manager,
        onboardingId,
      );

      for (const document of documents) {
        try {
          await this.objectStorage.deleteStagedObject({ objectKey: document.stagingObjectKey });

          if (document.finalObjectKey !== null) {
            await this.objectStorage.deleteStagedObject({ objectKey: document.finalObjectKey });
          }

          await this.onboardingDocumentsRepository.markErased(
            this.dataSource.manager,
            document.id,
            new Date(),
          );
        } catch {
          await this.recordEraseFailure(onboardingId, document.id);
        }
      }
    } catch (error: unknown) {
      this.logger.error(
        `Erasing documents of onboarding ${onboardingId} failed`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private async recordEraseFailure(onboardingId: string, documentId: string): Promise<void> {
    try {
      await this.auditService.logDocumentEraseFailed(this.dataSource, {
        resourceId: onboardingId,
        metadata: { documentId },
      });
    } catch (error: unknown) {
      this.logger.error(
        `Recording the erase failure of document ${documentId} failed`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
