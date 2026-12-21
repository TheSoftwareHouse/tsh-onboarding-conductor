import type { DataSource, EntityManager } from 'typeorm';
import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';
import type { AuditService } from '../audit/audit.service';
import type { ConsumerApiKey } from '../auth/consumer-api-key-verifier.port';
import type { ObjectStoragePort } from '../storage/object-storage.port';
import { WorkflowNotFoundException } from '../workflows/errors/workflow-not-found.exception';
import type { WorkflowRegistryService } from '../workflows/workflow-registry.service';
import { OnboardingDocumentEntity } from './entity/onboarding-document.entity';
import { OnboardingEntity } from './entity/onboarding.entity';
import { WorkflowEntity } from '../workflows/entity/workflow.entity';
import { WorkflowVersionEntity } from '../workflows/entity/workflow-version.entity';
import { DocumentNotFoundException } from './errors/document-not-found.exception';
import { OnboardingNotFoundException } from './errors/onboarding-not-found.exception';
import type { OnboardingDocumentsRepository } from './onboarding-documents.repository';
import { OnboardingResultService } from './onboarding-result.service';
import type { OnboardingTransitionsService } from './onboarding-transitions.service';
import type { OnboardingsRepository } from './onboardings.repository';

describe('OnboardingResultService', () => {
  const manager = { tag: 'transaction-manager' } as unknown as EntityManager;
  const key: ConsumerApiKey = { keyId: 'key-1', organizationId: 'org-1', name: 'Back end' };
  const callOrder: string[] = [];

  const definition = {
    steps: [{ name: 'details', data: { email: {}, secret: { persist: false } } }],
  } as unknown as NormalizedWorkflowDefinition;

  const createOnboarding = (overrides: Partial<OnboardingEntity> = {}) =>
    Object.assign(new OnboardingEntity(), {
      id: 'onboarding-1',
      organizationId: 'org-1',
      customerId: 'customer-1',
      businessId: null,
      workflowVersionId: 'version-1',
      workflowVersion: Object.assign(new WorkflowVersionEntity(), {
        version: 3,
        workflow: Object.assign(new WorkflowEntity(), { key: 'kyc' }),
      }),
      status: 'approved',
      currentStep: null,
      context: {
        email: 'jane@example.com',
        secret: 'hidden',
        kycOutcome: 'verified',
        kycReasonCodes: ['ID_OK'],
        kycCustomerMessage: 'All good',
      },
      rejectionReason: null,
      createdAt: new Date('2026-01-01T10:00:00.000Z'),
      updatedAt: new Date('2026-01-01T11:00:00.000Z'),
      completedAt: new Date('2026-01-01T11:00:00.000Z'),
      localRecordDroppedAt: null,
      ...overrides,
    });

  const createDocument = (overrides: Partial<OnboardingDocumentEntity> = {}) =>
    Object.assign(new OnboardingDocumentEntity(), {
      id: 'doc-1',
      onboardingId: 'onboarding-1',
      stepName: 'details',
      fieldName: 'passport',
      status: 'completed',
      finalObjectKey: 'final/doc-1',
      requestedContentType: 'image/jpeg',
      verifiedContentType: 'image/png',
      verifiedSizeBytes: 42,
      verifiedEtag: '"etag-1"',
      completedAt: new Date('2026-01-01T10:30:00.000Z'),
      erasedAt: null,
      ...overrides,
    });

  const createService = (
    options: {
      onboarding?: OnboardingEntity | null;
      document?: OnboardingDocumentEntity | null;
      listed?: OnboardingDocumentEntity[];
      auditFails?: boolean;
    } = {},
  ) => {
    callOrder.length = 0;
    const dataSource = {
      transaction: jest.fn(async (work: (entityManager: EntityManager) => Promise<unknown>) => {
        const result = await work(manager);
        callOrder.push('commit');

        return result;
      }),
    } as unknown as DataSource;
    const onboardingsRepository = {
      findById: jest
        .fn()
        .mockResolvedValue(
          options.onboarding === undefined ? createOnboarding() : options.onboarding,
        ),
    };
    const documentsRepository = {
      findById: jest
        .fn()
        .mockResolvedValue(options.document === undefined ? createDocument() : options.document),
      listByOnboarding: jest.fn().mockResolvedValue(options.listed ?? [createDocument()]),
    };
    const transitions = {
      describeTransitions: jest.fn(async () => {
        callOrder.push('describeTransitions');

        return { items: [{ id: 'move-1', current: true }], meta: { truncated: false } };
      }),
    };
    const auditService = {
      logOnboardingRead: jest.fn(async () => {
        callOrder.push('audit');

        if (options.auditFails) {
          throw new Error('audit unavailable');
        }
      }),
    };
    const workflowRegistryService = {
      getDefinitionByVersionId: jest.fn().mockResolvedValue(definition),
    };
    const objectStorage = {
      readObject: jest.fn(async () => {
        callOrder.push('readObject');

        return Buffer.from('bytes');
      }),
    };

    return {
      service: new OnboardingResultService(
        dataSource,
        onboardingsRepository as unknown as OnboardingsRepository,
        documentsRepository as unknown as OnboardingDocumentsRepository,
        transitions as unknown as OnboardingTransitionsService,
        auditService as unknown as AuditService,
        workflowRegistryService as unknown as WorkflowRegistryService,
        objectStorage as unknown as ObjectStoragePort,
      ),
      onboardingsRepository,
      documentsRepository,
      transitions,
      auditService,
      workflowRegistryService,
      objectStorage,
    };
  };

  describe('getResult', () => {
    it('answers status, steps, submitted data, documents and verdict, auditing first', async () => {
      const { service, auditService, transitions, workflowRegistryService } = createService();

      const result = await service.getResult('onboarding-1', key);

      expect(result).toEqual({
        onboardingId: 'onboarding-1',
        workflowId: 'kyc',
        workflowVersion: 3,
        status: 'approved',
        currentStep: null,
        createdAt: '2026-01-01T10:00:00.000Z',
        updatedAt: '2026-01-01T11:00:00.000Z',
        completedAt: '2026-01-01T11:00:00.000Z',
        customerId: 'customer-1',
        businessId: null,
        rejectionReason: null,
        localRecordDropped: false,
        localRecordDroppedAt: null,
        steps: { items: [{ id: 'move-1', current: true }], truncated: false },
        data: {
          fields: [{ key: 'email', label: 'Email', value: 'jane@example.com' }],
          otherData: {
            secret: 'hidden',
            kycOutcome: 'verified',
            kycReasonCodes: ['ID_OK'],
            kycCustomerMessage: 'All good',
          },
        },
        documents: [
          {
            documentId: 'doc-1',
            stepName: 'details',
            fieldName: 'passport',
            contentType: 'image/png',
            sizeBytes: 42,
            completedAt: '2026-01-01T10:30:00.000Z',
          },
        ],
        verdict: { outcome: 'verified', reasonCodes: [], customerMessage: null },
      });
      expect(auditService.logOnboardingRead).toHaveBeenCalledWith(manager, {
        key,
        onboardingId: 'onboarding-1',
      });
      expect(transitions.describeTransitions).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ id: 'onboarding-1' }),
      );
      expect(callOrder.indexOf('audit')).toBeLessThan(callOrder.indexOf('describeTransitions'));
      // On the transaction's manager: a second pool connection would deadlock concurrent reads.
      expect(workflowRegistryService.getDefinitionByVersionId).toHaveBeenCalledWith(
        'version-1',
        manager,
      );
    });

    it('answers a verified verdict without the reasons an earlier retry left in the context', async () => {
      const { service } = createService({
        onboarding: createOnboarding({
          context: {
            kycOutcome: 'verified',
            kycRetryStep: 'documents',
            kycReasonCodes: ['BLURRY_DOCUMENT'],
            kycCustomerMessage: 'Please send a sharper photo.',
          },
        }),
      });

      expect((await service.getResult('onboarding-1', key)).verdict).toEqual({
        outcome: 'verified',
        reasonCodes: [],
        customerMessage: null,
      });
    });

    it('answers a retry verdict with its reason codes and message', async () => {
      const { service } = createService({
        onboarding: createOnboarding({
          context: {
            kycOutcome: 'retry',
            kycReasonCodes: ['BLURRY_DOCUMENT'],
            kycCustomerMessage: 'Please send a sharper photo.',
          },
        }),
      });

      expect((await service.getResult('onboarding-1', key)).verdict).toEqual({
        outcome: 'retry',
        reasonCodes: ['BLURRY_DOCUMENT'],
        customerMessage: 'Please send a sharper photo.',
      });
    });

    it('answers a refused verdict with its reason codes and message', async () => {
      const { service } = createService({
        onboarding: createOnboarding({
          status: 'rejected',
          rejectionReason: 'CONNECTOR_REJECTED',
          context: {
            kycOutcome: 'refused',
            kycReasonCodes: ['FORGERY', 7, 'BAD_QUALITY'],
            kycCustomerMessage: 'Please retry',
          },
        }),
      });

      const result = await service.getResult('onboarding-1', key);

      expect(result.rejectionReason).toBe('CONNECTOR_REJECTED');
      expect(result.verdict).toEqual({
        outcome: 'refused',
        reasonCodes: ['FORGERY', 'BAD_QUALITY'],
        customerMessage: 'Please retry',
      });
    });

    it('answers no verdict when the context holds no outcome', async () => {
      const { service } = createService({
        onboarding: createOnboarding({ context: { email: 'jane@example.com' } }),
      });

      expect((await service.getResult('onboarding-1', key)).verdict).toBeNull();
    });

    it('lists only completed documents that are not erased', async () => {
      const { service } = createService({
        listed: [
          createDocument({ id: 'doc-pending', status: 'pending' }),
          createDocument({ id: 'doc-expired', status: 'expired' }),
          createDocument({ id: 'doc-ok' }),
        ],
      });

      const { documents } = await service.getResult('onboarding-1', key);

      expect(documents.map((document) => document.documentId)).toEqual(['doc-ok']);
    });

    it('treats every key as other data when the definition is no longer available', async () => {
      const { service, workflowRegistryService } = createService();
      workflowRegistryService.getDefinitionByVersionId.mockRejectedValue(
        new WorkflowNotFoundException(),
      );

      const { data } = await service.getResult('onboarding-1', key);

      expect(data?.fields).toEqual([]);
      expect(data?.otherData).toMatchObject({ email: 'jane@example.com' });
    });

    it('answers the essentials only once the local record was dropped', async () => {
      const { service, documentsRepository } = createService({
        onboarding: createOnboarding({
          localRecordDroppedAt: new Date('2026-01-02T00:00:00.000Z'),
          context: {},
        }),
      });

      const result = await service.getResult('onboarding-1', key);

      expect(result).toMatchObject({
        status: 'approved',
        localRecordDropped: true,
        localRecordDroppedAt: '2026-01-02T00:00:00.000Z',
        steps: { items: [{ id: 'move-1', current: true }], truncated: false },
        data: null,
        verdict: null,
        documents: [],
      });
      expect(documentsRepository.listByOnboarding).not.toHaveBeenCalled();
    });

    it('answers an unknown onboarding as not found, writing no audit row', async () => {
      const { service, auditService } = createService({ onboarding: null });

      await expect(service.getResult('missing', key)).rejects.toBeInstanceOf(
        OnboardingNotFoundException,
      );
      expect(auditService.logOnboardingRead).not.toHaveBeenCalled();
    });

    it("answers another organization's onboarding as not found, writing no audit row", async () => {
      const { service, auditService } = createService({
        onboarding: createOnboarding({ organizationId: 'org-2' }),
      });

      await expect(service.getResult('onboarding-1', key)).rejects.toBeInstanceOf(
        OnboardingNotFoundException,
      );
      expect(auditService.logOnboardingRead).not.toHaveBeenCalled();
    });

    it('reads unscoped, as the anonymous actor, when auth is off', async () => {
      const { service, auditService } = createService({
        onboarding: createOnboarding({ organizationId: 'org-2' }),
      });

      await expect(service.getResult('onboarding-1', null)).resolves.toMatchObject({
        onboardingId: 'onboarding-1',
      });
      expect(auditService.logOnboardingRead).toHaveBeenCalledWith(manager, {
        key: null,
        onboardingId: 'onboarding-1',
      });
    });

    it('returns no data when the audit row cannot be written', async () => {
      const { service, transitions, workflowRegistryService } = createService({
        auditFails: true,
      });

      await expect(service.getResult('onboarding-1', key)).rejects.toThrow('audit unavailable');
      expect(transitions.describeTransitions).not.toHaveBeenCalled();
      expect(workflowRegistryService.getDefinitionByVersionId).not.toHaveBeenCalled();
    });
  });

  describe('readDocument', () => {
    it('reads the object after the commit with the final key, verified etag and verified size', async () => {
      const { service, auditService, objectStorage } = createService();

      const result = await service.readDocument('onboarding-1', 'doc-1', key);

      expect(result).toEqual({ content: Buffer.from('bytes'), contentType: 'image/png' });
      expect(auditService.logOnboardingRead).toHaveBeenCalledWith(manager, {
        key,
        onboardingId: 'onboarding-1',
        documentId: 'doc-1',
      });
      expect(objectStorage.readObject).toHaveBeenCalledWith({
        objectKey: 'final/doc-1',
        expectedEtag: '"etag-1"',
        maxBytes: 42,
      });
      expect(callOrder).toEqual(['audit', 'commit', 'readObject']);
    });

    it('falls back to the requested content type when none was verified', async () => {
      const { service } = createService({
        document: createDocument({ verifiedContentType: null }),
      });

      expect((await service.readDocument('onboarding-1', 'doc-1', key)).contentType).toBe(
        'image/jpeg',
      );
    });

    it('reads unscoped, as the anonymous actor, when auth is off', async () => {
      const { service, auditService } = createService({
        onboarding: createOnboarding({ organizationId: 'org-2' }),
      });

      await service.readDocument('onboarding-1', 'doc-1', null);

      expect(auditService.logOnboardingRead).toHaveBeenCalledWith(manager, {
        key: null,
        onboardingId: 'onboarding-1',
        documentId: 'doc-1',
      });
    });

    it.each([
      ['an unknown onboarding', { onboarding: null }],
      [
        "another organization's onboarding",
        { onboarding: createOnboarding({ organizationId: 'org-2' }) },
      ],
      ['an unknown document', { document: null }],
      ["another onboarding's document", { document: createDocument({ onboardingId: 'other' }) }],
      [
        'a pending document',
        { document: createDocument({ status: 'pending', finalObjectKey: null }) },
      ],
      ['an expired document', { document: createDocument({ status: 'expired' }) }],
      ['an erased document', { document: createDocument({ erasedAt: new Date() }) }],
      ['a document without a final object', { document: createDocument({ finalObjectKey: null }) }],
      [
        'a completed document of a dropped onboarding whose erase failed',
        { onboarding: createOnboarding({ localRecordDroppedAt: new Date() }) },
      ],
    ])('answers %s as not found, with no audit row and no read', async (_label, options) => {
      const { service, auditService, objectStorage } = createService(options);

      await expect(service.readDocument('onboarding-1', 'doc-1', key)).rejects.toBeInstanceOf(
        DocumentNotFoundException,
      );
      expect(auditService.logOnboardingRead).not.toHaveBeenCalled();
      expect(objectStorage.readObject).not.toHaveBeenCalled();
    });

    it('reads no bytes when the audit row cannot be written', async () => {
      const { service, objectStorage } = createService({ auditFails: true });

      await expect(service.readDocument('onboarding-1', 'doc-1', key)).rejects.toThrow(
        'audit unavailable',
      );
      expect(objectStorage.readObject).not.toHaveBeenCalled();
    });

    it('lets a failing object read surface', async () => {
      const { service, objectStorage } = createService();
      objectStorage.readObject.mockRejectedValue(new Error('storage etag mismatch'));

      await expect(service.readDocument('onboarding-1', 'doc-1', key)).rejects.toThrow(
        'storage etag mismatch',
      );
    });
  });
});
