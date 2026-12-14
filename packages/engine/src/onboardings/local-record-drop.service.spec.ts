import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { CustomerDataDeliveriesRepository } from '../customers/customer-data-deliveries.repository';
import type { ObjectStoragePort } from '../storage/object-storage.port';
import { OnboardingDocumentEntity } from './entity/onboarding-document.entity';
import { OnboardingEntity } from './entity/onboarding.entity';
import { LocalRecordDropService } from './local-record-drop.service';
import { OnboardingDocumentsRepository } from './onboarding-documents.repository';

describe('LocalRecordDropService', () => {
  const manager = {} as EntityManager;
  const onboardingId = '01912345-6789-7abc-8def-0123456789ab';

  const createOnboarding = (overrides: Partial<OnboardingEntity> = {}): OnboardingEntity =>
    Object.assign(new OnboardingEntity(), {
      id: onboardingId,
      context: { secret: 'value' },
      completedAt: new Date('2026-07-20T10:00:00.000Z'),
      localRecordDroppedAt: null,
      ...overrides,
    });

  const createDocument = (
    id: string,
    overrides: Partial<OnboardingDocumentEntity> = {},
  ): OnboardingDocumentEntity =>
    Object.assign(new OnboardingDocumentEntity(), {
      id,
      onboardingId,
      stagingObjectKey: `staging/${id}`,
      finalObjectKey: `final/${id}`,
      erasedAt: null,
      ...overrides,
    });

  const createService = (
    options: { essentials?: boolean; documents?: OnboardingDocumentEntity[] } = {},
  ) => {
    const { essentials = true, documents = [] } = options;
    const dataSource = { manager } as unknown as DataSource;
    const auditService = {
      logLocalRecordDropped: jest.fn().mockResolvedValue(undefined),
      logDocumentEraseFailed: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AuditService>;
    const deliveries = {
      hasEssentialsDelivery: jest.fn().mockResolvedValue(essentials),
    } as unknown as jest.Mocked<CustomerDataDeliveriesRepository>;
    const documentsRepository = {
      listByOnboarding: jest.fn().mockResolvedValue(documents),
      markErased: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<OnboardingDocumentsRepository>;
    const storage = {
      deleteStagedObject: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<ObjectStoragePort>;

    return {
      service: new LocalRecordDropService(
        dataSource,
        auditService,
        deliveries,
        documentsRepository,
        storage,
      ),
      auditService,
      deliveries,
      documentsRepository,
      storage,
    };
  };

  describe('dropIfDue', () => {
    it('does not drop an onboarding that has not completed', async () => {
      const { service, deliveries, auditService } = createService();
      const onboarding = createOnboarding({ completedAt: null });

      await expect(service.dropIfDue(manager, onboarding)).resolves.toBe(false);

      expect(deliveries.hasEssentialsDelivery).not.toHaveBeenCalled();
      expect(onboarding.context).toEqual({ secret: 'value' });
      expect(auditService.logLocalRecordDropped).not.toHaveBeenCalled();
    });

    it('does not drop when no delivery chose essentials, only full ones or none', async () => {
      const { service, deliveries, auditService } = createService({ essentials: false });
      const onboarding = createOnboarding();

      await expect(service.dropIfDue(manager, onboarding)).resolves.toBe(false);

      expect(deliveries.hasEssentialsDelivery).toHaveBeenCalledWith(manager, onboardingId);
      expect(onboarding.context).toEqual({ secret: 'value' });
      expect(onboarding.localRecordDroppedAt).toBeNull();
      expect(auditService.logLocalRecordDropped).not.toHaveBeenCalled();
    });

    it('drops when one delivery chose essentials, clearing the context and filing a value-free row', async () => {
      const { service, auditService } = createService({
        documents: [createDocument('doc-1'), createDocument('doc-2')],
      });
      const onboarding = createOnboarding();

      await expect(service.dropIfDue(manager, onboarding)).resolves.toBe(true);

      expect(onboarding.context).toEqual({});
      expect(onboarding.localRecordDroppedAt).toBeInstanceOf(Date);
      expect(auditService.logLocalRecordDropped).toHaveBeenCalledWith(manager, {
        resourceId: onboardingId,
        metadata: { documentCount: 2 },
      });
    });
  });

  describe('eraseDocuments', () => {
    it('deletes the staged and final keys and marks the document erased', async () => {
      const { service, storage, documentsRepository } = createService({
        documents: [createDocument('doc-1'), createDocument('doc-2', { finalObjectKey: null })],
      });

      await service.eraseDocuments(onboardingId);

      expect(storage.deleteStagedObject.mock.calls).toEqual([
        [{ objectKey: 'staging/doc-1' }],
        [{ objectKey: 'final/doc-1' }],
        [{ objectKey: 'staging/doc-2' }],
      ]);
      expect(documentsRepository.markErased).toHaveBeenCalledTimes(2);
      expect(documentsRepository.markErased).toHaveBeenCalledWith(
        manager,
        'doc-1',
        expect.any(Date),
      );
    });

    it('audits a failing delete and still erases the next document', async () => {
      const { service, storage, documentsRepository, auditService } = createService({
        documents: [createDocument('doc-1'), createDocument('doc-2')],
      });
      storage.deleteStagedObject.mockRejectedValueOnce(new Error('s3 down'));

      await expect(service.eraseDocuments(onboardingId)).resolves.toBeUndefined();

      expect(auditService.logDocumentEraseFailed).toHaveBeenCalledTimes(1);
      expect(auditService.logDocumentEraseFailed).toHaveBeenCalledWith(expect.anything(), {
        resourceId: onboardingId,
        metadata: { documentId: 'doc-1' },
      });
      expect(documentsRepository.markErased).toHaveBeenCalledTimes(1);
      expect(documentsRepository.markErased).toHaveBeenCalledWith(
        manager,
        'doc-2',
        expect.any(Date),
      );
    });

    it('never throws when listing the documents fails', async () => {
      const { service, documentsRepository } = createService();
      documentsRepository.listByOnboarding.mockRejectedValue(new Error('db down'));

      await expect(service.eraseDocuments(onboardingId)).resolves.toBeUndefined();
    });
  });
});
