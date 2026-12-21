import { Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { OnboardingAgreementsRepository } from '../onboardings/onboarding-agreements.repository';
import { WorkflowRegistryService } from '../workflows/workflow-registry.service';
import { AgreementKeyCatalog } from './agreement-key-catalog';
import { AgreementsRepository } from './agreements.repository';
import { AgreementsService } from './agreements.service';
import { AgreementEntity } from './entity/agreement.entity';
import { AgreementVersionEntity } from './entity/agreement-version.entity';
import { AgreementFamilyNotFoundException } from './errors/agreement-family-not-found.exception';
import { AgreementTypeMismatchException } from './errors/agreement-type-mismatch.exception';
import { AgreementVersionConflictException } from './errors/agreement-version-conflict.exception';
import { AgreementVersionMismatchException } from './errors/agreement-version-mismatch.exception';

const KEY = 'eu-b2c-terms';
const OPERATOR = 'operator-oid';
const ORGANIZATION = 'organization-1';
const ONBOARDING_A = '01912345-6789-7abc-8def-0123456789a1';

const createAgreement = (
  version: number,
  overrides: Partial<AgreementVersionEntity> = {},
): AgreementVersionEntity =>
  Object.assign(new AgreementVersionEntity(), {
    agreementVersionId: `01912345-6789-7abc-8def-00000000000${version}`,
    agreementId: '01912345-6789-7abc-8def-0000000000a1',
    version,
    publishedAt: new Date('2026-02-01T00:00:00.000Z'),
    createdAt: new Date('2026-02-01T00:00:00.000Z'),
    agreement: Object.assign(new AgreementEntity(), {
      id: '01912345-6789-7abc-8def-0000000000a1',
      key: KEY,
      type: 'terms_and_conditions',
    }),
    ...overrides,
  });

/** A unique violation as the Postgres driver reports it, wrapped the way TypeORM wraps it. */
const createUniqueViolation = (constraint: string) =>
  Object.assign(new Error('duplicate key value violates unique constraint'), {
    driverError: { code: '23505', constraint },
  });

function createSut() {
  const manager = {} as EntityManager;
  const dataSource = {
    manager,
    transaction: jest.fn(async (callback: (tx: EntityManager) => Promise<unknown>) => {
      return callback(manager);
    }),
  } as unknown as DataSource;

  const agreementsRepository = {
    createNextVersion: jest.fn(),
    findLatestForKeys: jest.fn(),
    findById: jest.fn(),
    findFamilyByKey: jest.fn(),
    listFamilies: jest.fn(),
    listVersions: jest.fn(),
  } as unknown as jest.Mocked<AgreementsRepository>;

  const onboardingAgreementsRepository = {
    createPendingLinks: jest.fn().mockResolvedValue([]),
    acceptLink: jest.fn(),
    findSummaries: jest.fn(),
  } as unknown as jest.Mocked<OnboardingAgreementsRepository>;

  const workflowRegistryService = {
    listAgreementReferences: jest.fn().mockResolvedValue(new Map()),
  } as unknown as jest.Mocked<WorkflowRegistryService>;

  const auditService = {
    logAgreement: jest.fn(),
  } as unknown as jest.Mocked<AuditService>;

  const organizationsRepository = {
    listIds: jest.fn().mockResolvedValue([ORGANIZATION]),
  } as unknown as jest.Mocked<OrganizationsRepository>;

  const agreementKeyCatalog = new AgreementKeyCatalog(agreementsRepository);

  return {
    manager,
    dataSource,
    agreementsRepository,
    onboardingAgreementsRepository,
    workflowRegistryService,
    auditService,
    organizationsRepository,
    sut: new AgreementsService(
      dataSource,
      agreementsRepository,
      onboardingAgreementsRepository,
      workflowRegistryService,
      auditService,
      agreementKeyCatalog,
      organizationsRepository,
    ),
  };
}

describe('AgreementsService', () => {
  describe('onApplicationBootstrap', () => {
    const declare = (entries: Array<[string, string[]]>) => new Map(entries);

    it('warns once per missing key in the pinned format', async () => {
      const context = createSut();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      context.workflowRegistryService.listDeclaredAgreementKeys = jest.fn().mockResolvedValue(
        declare([
          ['gone', ['wf-a', 'wf-b']],
          [KEY, ['wf-a']],
        ]),
      );
      context.agreementsRepository.findLatestForKeys.mockResolvedValue(
        new Map([[KEY, createAgreement(1)]]),
      );

      await context.sut.onApplicationBootstrap();

      expect(context.agreementsRepository.findLatestForKeys).toHaveBeenCalledWith(
        context.manager,
        ORGANIZATION,
        ['gone', KEY],
      );
      expect(context.workflowRegistryService.listDeclaredAgreementKeys).toHaveBeenCalledWith(
        ORGANIZATION,
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        'AGREEMENT_NOT_PUBLISHED organization=organization-1 key=gone workflows=wf-a,wf-b: onboarding starts of these workflows fail until a version is published',
      );
    });

    it('checks each organization on its own', async () => {
      const context = createSut();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      context.organizationsRepository.listIds.mockResolvedValue(['org-a', 'org-b']);
      context.workflowRegistryService.listDeclaredAgreementKeys = jest
        .fn()
        .mockResolvedValue(declare([[KEY, ['wf-a']]]));
      context.agreementsRepository.findLatestForKeys.mockImplementation(
        async (_manager, organizationId) =>
          organizationId === 'org-a' ? new Map([[KEY, createAgreement(1)]]) : new Map(),
      );

      await context.sut.onApplicationBootstrap();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('organization=org-b key=eu-b2c-terms'),
      );
    });

    it('logs nothing when every key resolves', async () => {
      const context = createSut();
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      context.workflowRegistryService.listDeclaredAgreementKeys = jest
        .fn()
        .mockResolvedValue(declare([[KEY, ['wf-a']]]));
      context.agreementsRepository.findLatestForKeys.mockResolvedValue(
        new Map([[KEY, createAgreement(1)]]),
      );

      await context.sut.onApplicationBootstrap();

      expect(warn).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    });

    it('logs at error without throwing when the lookup fails', async () => {
      const context = createSut();
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      context.workflowRegistryService.listDeclaredAgreementKeys = jest
        .fn()
        .mockRejectedValue(new Error('db down'));

      await expect(context.sut.onApplicationBootstrap()).resolves.toBeUndefined();

      expect(error).toHaveBeenCalledTimes(1);
      expect(error).toHaveBeenCalledWith('AGREEMENT_BOOT_CHECK_FAILED reason=db down');
    });
  });

  describe('publish', () => {
    it('creates the version and files one published row, without any link count', async () => {
      const context = createSut();
      const published = createAgreement(2);
      context.agreementsRepository.createNextVersion.mockResolvedValue(published);

      const result = await context.sut.publish(ORGANIZATION, KEY, 'terms_and_conditions', OPERATOR);

      expect(result).toBe(published);
      expect(context.agreementsRepository.createNextVersion).toHaveBeenCalledWith(
        context.manager,
        ORGANIZATION,
        KEY,
        'terms_and_conditions',
        undefined,
      );
      expect(context.auditService.logAgreement).toHaveBeenCalledTimes(1);
      expect(context.auditService.logAgreement).toHaveBeenCalledWith(context.manager, {
        action: 'agreement.version_published',
        actorId: OPERATOR,
        resourceId: published.agreementVersionId,
        metadata: { key: KEY, type: 'terms_and_conditions', version: 2 },
      });
    });

    it('touches no onboarding: no link, no onboarding lookup, no notification', async () => {
      const context = createSut();
      context.agreementsRepository.createNextVersion.mockResolvedValue(createAgreement(2));

      await context.sut.publish(ORGANIZATION, KEY, 'terms_and_conditions', OPERATOR);

      expect(context.onboardingAgreementsRepository.createPendingLinks).not.toHaveBeenCalled();
      expect(context.onboardingAgreementsRepository.findSummaries).not.toHaveBeenCalled();
    });

    it('lets a type mismatch from the repository through untouched, writing no audit row', async () => {
      const context = createSut();
      context.agreementsRepository.createNextVersion.mockRejectedValue(
        new AgreementTypeMismatchException(KEY, 'terms_and_conditions', 'privacy_notice'),
      );

      await expect(
        context.sut.publish(ORGANIZATION, KEY, 'privacy_notice', OPERATOR),
      ).rejects.toThrow(AgreementTypeMismatchException);

      expect(context.auditService.logAgreement).not.toHaveBeenCalled();
    });

    it('hands expectedVersion to the repository and lets its mismatch through, writing no audit row', async () => {
      const context = createSut();
      context.agreementsRepository.createNextVersion.mockRejectedValue(
        new AgreementVersionMismatchException(KEY, 1, 2),
      );

      await expect(
        context.sut.publish(ORGANIZATION, KEY, 'terms_and_conditions', OPERATOR, 1),
      ).rejects.toThrow(AgreementVersionMismatchException);

      expect(context.agreementsRepository.createNextVersion).toHaveBeenCalledWith(
        context.manager,
        ORGANIZATION,
        KEY,
        'terms_and_conditions',
        1,
      );
      expect(context.auditService.logAgreement).not.toHaveBeenCalled();
    });

    it('publishes version one of a family nothing was ever published under', async () => {
      const context = createSut();
      const published = createAgreement(1);
      context.agreementsRepository.createNextVersion.mockResolvedValue(published);

      const result = await context.sut.publish(ORGANIZATION, KEY, 'terms_and_conditions', OPERATOR);

      expect(result).toBe(published);
    });

    it('reports the losing half of two concurrent publishes as a version conflict', async () => {
      const context = createSut();
      context.agreementsRepository.createNextVersion.mockRejectedValue(
        createUniqueViolation('uq_agreement_versions_agreement_version'),
      );

      await expect(
        context.sut.publish(ORGANIZATION, KEY, 'terms_and_conditions', OPERATOR),
      ).rejects.toThrow(AgreementVersionConflictException);
      expect(context.auditService.logAgreement).not.toHaveBeenCalled();
    });

    it('leaves a unique violation on another constraint alone', async () => {
      const context = createSut();
      const failure = createUniqueViolation('uq_something_else');
      context.agreementsRepository.createNextVersion.mockRejectedValue(failure);

      await expect(
        context.sut.publish(ORGANIZATION, KEY, 'terms_and_conditions', OPERATOR),
      ).rejects.toBe(failure);
    });
  });

  describe('listFamilies', () => {
    it('fills usedByCount with the number of workflows declaring each key', async () => {
      const context = createSut();
      const family = {
        key: KEY,
        type: 'terms_and_conditions' as const,
        currentVersion: 2,
        versionCount: 2,
        lastPublishedAt: new Date('2026-02-01T00:00:00.000Z'),
      };
      context.agreementsRepository.listFamilies.mockResolvedValue({
        items: [family, { ...family, key: 'other' }],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      context.workflowRegistryService.listAgreementReferences.mockResolvedValue(
        new Map([
          [
            KEY,
            [
              { workflowId: 'a', name: null, revisions: [] },
              { workflowId: 'b', name: null, revisions: [] },
            ],
          ],
        ]),
      );

      const result = await context.sut.listFamilies(ORGANIZATION, { search: 'eu' });

      expect(context.agreementsRepository.listFamilies).toHaveBeenCalledWith(
        context.manager,
        ORGANIZATION,
        { search: 'eu' },
      );
      expect(context.workflowRegistryService.listAgreementReferences).toHaveBeenCalledWith(
        ORGANIZATION,
      );
      expect(result.items.map((item) => item.usedByCount)).toEqual([2, 0]);
      expect(result.total).toBe(2);
    });
  });

  describe('listVersions', () => {
    it('marks the version the family points at as current', async () => {
      const context = createSut();
      const [v2, v1] = [createAgreement(2), createAgreement(1)];
      context.agreementsRepository.findFamilyByKey.mockResolvedValue(
        Object.assign(new AgreementEntity(), {
          id: 'family-1',
          currentVersionId: v2.agreementVersionId,
        }),
      );
      context.agreementsRepository.listVersions.mockResolvedValue({
        items: [v2, v1],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });

      const result = await context.sut.listVersions(ORGANIZATION, KEY, { page: 1, limit: 20 });

      expect(context.agreementsRepository.listVersions).toHaveBeenCalledWith(
        context.manager,
        'family-1',
        { page: 1, limit: 20 },
      );
      expect(result.items.map((item) => item.current)).toEqual([true, false]);
    });

    it('answers a family of another organization like an unknown one', async () => {
      const context = createSut();
      context.agreementsRepository.findFamilyByKey.mockImplementation(
        async (_manager, organizationId) =>
          organizationId === 'org-owner' ? new AgreementEntity() : undefined,
      );

      await expect(context.sut.listVersions('org-other', KEY, {})).rejects.toThrow(
        AgreementFamilyNotFoundException,
      );
      expect(context.agreementsRepository.findFamilyByKey).toHaveBeenCalledWith(
        context.manager,
        'org-other',
        KEY,
      );
    });

    it('refuses a key that names no family', async () => {
      const context = createSut();
      context.agreementsRepository.findFamilyByKey.mockResolvedValue(undefined);

      await expect(context.sut.listVersions(ORGANIZATION, 'missing', {})).rejects.toThrow(
        AgreementFamilyNotFoundException,
      );
    });
  });

  describe('listWorkflows', () => {
    const references = ['a', 'b', 'c'].map((workflowId) => ({
      workflowId,
      name: null,
      revisions: [],
    }));

    it('paginates the key references in memory', async () => {
      const context = createSut();
      context.agreementsRepository.findFamilyByKey.mockResolvedValue(new AgreementEntity());
      context.workflowRegistryService.listAgreementReferences.mockResolvedValue(
        new Map([[KEY, references]]),
      );

      const result = await context.sut.listWorkflows(ORGANIZATION, KEY, { page: 2, limit: 2 });

      expect(result.items.map((item) => item.workflowId)).toEqual(['c']);
      expect(result).toMatchObject({ total: 3, page: 2, limit: 2, totalPages: 2 });
    });

    it('lists nothing for a family no workflow declares', async () => {
      const context = createSut();
      context.agreementsRepository.findFamilyByKey.mockResolvedValue(new AgreementEntity());

      const result = await context.sut.listWorkflows(ORGANIZATION, KEY, {});

      expect(result).toMatchObject({ items: [], total: 0, totalPages: 0 });
    });

    it('refuses a key that names no family', async () => {
      const context = createSut();
      context.agreementsRepository.findFamilyByKey.mockResolvedValue(undefined);

      await expect(context.sut.listWorkflows(ORGANIZATION, 'missing', {})).rejects.toThrow(
        AgreementFamilyNotFoundException,
      );
    });
  });

  describe('findLatestForKeys', () => {
    it('resolves every family named in one read', async () => {
      const context = createSut();
      const latest = new Map([[KEY, createAgreement(2)]]);
      context.agreementsRepository.findLatestForKeys.mockResolvedValue(latest);

      await expect(
        context.sut.findLatestForKeys(context.manager, ORGANIZATION, [KEY]),
      ).resolves.toBe(latest);
      expect(context.agreementsRepository.findLatestForKeys).toHaveBeenCalledWith(
        context.manager,
        ORGANIZATION,
        [KEY],
      );
    });
  });

  describe('linkPending', () => {
    it('records the link it created against the onboarding, naming what caused it', async () => {
      const context = createSut();
      const agreement = createAgreement(1);
      context.onboardingAgreementsRepository.createPendingLinks.mockResolvedValue([
        { onboardingId: ONBOARDING_A, created: true },
      ]);

      await expect(
        context.sut.linkPending(context.manager, agreement, ONBOARDING_A, 'onboarding_start'),
      ).resolves.toBe(true);

      expect(context.auditService.logAgreement).toHaveBeenCalledWith(context.manager, {
        action: 'agreement.linked',
        resourceId: ONBOARDING_A,
        metadata: {
          agreementId: agreement.agreementVersionId,
          key: KEY,
          version: 1,
          origin: 'onboarding_start',
        },
      });
    });

    it('records nothing for a pair that was already linked', async () => {
      const context = createSut();
      context.onboardingAgreementsRepository.createPendingLinks.mockResolvedValue([
        { onboardingId: ONBOARDING_A, created: false },
      ]);

      await expect(
        context.sut.linkPending(
          context.manager,
          createAgreement(1),
          ONBOARDING_A,
          'onboarding_start',
        ),
      ).resolves.toBe(false);

      expect(context.auditService.logAgreement).not.toHaveBeenCalled();
    });
  });
});
