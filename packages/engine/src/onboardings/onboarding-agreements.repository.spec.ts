import { EntityManager } from 'typeorm';
import { AgreementEntity } from '../agreements/entity/agreement.entity';
import { AgreementVersionEntity } from '../agreements/entity/agreement-version.entity';
import {
  OnboardingAgreementsRepository,
  type AgreementLinkResult,
} from './onboarding-agreements.repository';

describe('OnboardingAgreementsRepository', () => {
  const createAgreementVersion = (
    overrides: Partial<AgreementVersionEntity> = {},
  ): AgreementVersionEntity =>
    Object.assign(new AgreementVersionEntity(), {
      agreementVersionId: 'agreement-version-2',
      agreementId: 'agreement-1',
      version: 2,
      publishedAt: new Date('2026-01-02T00:00:00.000Z'),
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
      agreement: Object.assign(new AgreementEntity(), {
        id: 'agreement-1',
        key: 'eu-b2c-terms',
        type: 'terms_and_conditions',
      }),
      ...overrides,
    });

  const createHarness = () => {
    const manager = {
      query: jest.fn().mockResolvedValue([]),
    } as unknown as EntityManager;

    return { sut: new OnboardingAgreementsRepository(), manager };
  };

  const readQueryCall = (manager: EntityManager, index: number): [string, unknown[]] =>
    (manager.query as jest.Mock).mock.calls[index] as [string, unknown[]];

  describe('createPendingLinks', () => {
    it('links every onboarding as pending in one statement', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        { onboardingId: 'onboarding-1', created: true },
        { onboardingId: 'onboarding-2', created: true },
      ] satisfies AgreementLinkResult[]);

      const result = await harness.sut.createPendingLinks(
        harness.manager,
        createAgreementVersion(),
        ['onboarding-1', 'onboarding-2'],
      );

      expect(harness.manager.query).toHaveBeenCalledTimes(1);
      const [sql, parameters] = readQueryCall(harness.manager, 0);
      expect(sql).toContain('INSERT INTO onboarding_agreements');
      expect(sql).toContain('agreement_version_id');
      expect(parameters).toEqual([
        ['onboarding-1', 'onboarding-2'],
        'agreement-version-2',
        'pending',
      ]);
      expect(result).toEqual([
        { onboardingId: 'onboarding-1', created: true },
        { onboardingId: 'onboarding-2', created: true },
      ]);
    });

    it('reports an already-linked pair as not created instead of inserting a second row', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        { onboardingId: 'onboarding-1', created: false },
      ] satisfies AgreementLinkResult[]);

      const result = await harness.sut.createPendingLinks(
        harness.manager,
        createAgreementVersion(),
        ['onboarding-1'],
      );

      expect(result).toEqual([{ onboardingId: 'onboarding-1', created: false }]);
      expect(harness.manager.query).toHaveBeenCalledTimes(1);
      const [sql] = readQueryCall(harness.manager, 0);
      expect(sql).toContain('ON CONFLICT ON CONSTRAINT pk_onboarding_agreements DO NOTHING');
    });

    it('sends the onboarding ids in chunks rather than one statement per onboarding', async () => {
      const harness = createHarness();
      const onboardingIds = Array.from({ length: 1200 }, (_, index) => `onboarding-${index}`);
      (harness.manager.query as jest.Mock).mockImplementation(
        async (_sql: string, parameters: unknown[]) =>
          (parameters[0] as string[]).map((onboardingId) => ({ onboardingId, created: true })),
      );

      const result = await harness.sut.createPendingLinks(
        harness.manager,
        createAgreementVersion(),
        onboardingIds,
      );

      expect(harness.manager.query).toHaveBeenCalledTimes(3);
      expect(
        (harness.manager.query as jest.Mock).mock.calls.map(
          (call) => (call[1] as [string[]])[0].length,
        ),
      ).toEqual([500, 500, 200]);
      expect(result).toHaveLength(1200);
    });

    it('issues no statement when there is nothing to link', async () => {
      const harness = createHarness();

      const result = await harness.sut.createPendingLinks(
        harness.manager,
        createAgreementVersion(),
        [],
      );

      expect(result).toEqual([]);
      expect(harness.manager.query).not.toHaveBeenCalled();
    });
  });

  describe('acceptLink', () => {
    it('writes the accepted status and its timestamp in the same statement', async () => {
      const harness = createHarness();
      const acceptedAt = new Date('2026-03-01T10:00:00.000Z');
      (harness.manager.query as jest.Mock).mockResolvedValue([
        {
          onboardingId: 'onboarding-1',
          agreementVersionId: 'agreement-version-2',
          status: 'accepted',
          acceptedAt,
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
        },
      ]);

      const result = await harness.sut.acceptLink(
        harness.manager,
        createAgreementVersion(),
        'onboarding-1',
        acceptedAt,
      );

      expect(harness.manager.query).toHaveBeenCalledTimes(1);
      const [sql, parameters] = readQueryCall(harness.manager, 0);
      expect(sql).toContain('accepted_at');
      expect(parameters).toEqual(['onboarding-1', 'agreement-version-2', 'accepted', acceptedAt]);
      expect(result.status).toBe('accepted');
      expect(result.acceptedAt).toEqual(acceptedAt);
    });

    it('upserts the link so a never-linked onboarding can still accept', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        {
          onboardingId: 'onboarding-1',
          agreementVersionId: 'agreement-version-2',
          status: 'accepted',
          acceptedAt: new Date('2026-03-01T10:00:00.000Z'),
          createdAt: new Date('2026-03-01T10:00:00.000Z'),
        },
      ]);

      await harness.sut.acceptLink(
        harness.manager,
        createAgreementVersion(),
        'onboarding-1',
        new Date('2026-03-01T10:00:00.000Z'),
      );

      const [sql] = readQueryCall(harness.manager, 0);
      expect(sql).toContain('ON CONFLICT ON CONSTRAINT pk_onboarding_agreements DO UPDATE');
      expect(sql).toContain('COALESCE(onboarding_agreements.accepted_at, EXCLUDED.accepted_at)');
    });
  });

  describe('findLink', () => {
    it('reports the link the pair already holds', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        {
          onboardingId: 'onboarding-1',
          agreementVersionId: 'agreement-version-2',
          status: 'pending',
          acceptedAt: null,
          createdAt: new Date('2026-02-01T00:00:00.000Z'),
        },
      ]);

      const result = await harness.sut.findLink(
        harness.manager,
        createAgreementVersion(),
        'onboarding-1',
      );

      const [sql, parameters] = readQueryCall(harness.manager, 0);
      expect(sql).toContain('FROM onboarding_agreements');
      expect(parameters).toEqual(['onboarding-1', 'agreement-version-2']);
      expect(result).toEqual(
        expect.objectContaining({ agreementVersionId: 'agreement-version-2', status: 'pending' }),
      );
    });

    it('reports a pair that was never linked as undefined rather than an empty row', async () => {
      const harness = createHarness();

      await expect(
        harness.sut.findLink(harness.manager, createAgreementVersion(), 'onboarding-1'),
      ).resolves.toBeUndefined();
    });
  });

  describe('findSummaries', () => {
    it('pairs the accepted version of each held family with its latest published version', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        {
          key: 'eu-b2c-terms',
          type: 'terms_and_conditions',
          latestAgreementId: 'agreement-version-2',
          latestVersion: 2,
          acceptedVersion: 1,
          acceptedAt: new Date('2026-02-01T00:00:00.000Z'),
        },
        {
          key: 'eu-b2c-privacy',
          type: 'privacy_notice',
          latestAgreementId: 'privacy-version-1',
          latestVersion: 1,
          acceptedVersion: null,
          acceptedAt: null,
        },
      ]);

      const result = await harness.sut.findSummaries(harness.manager, 'onboarding-1');

      expect(harness.manager.query).toHaveBeenCalledTimes(1);
      const [, parameters] = readQueryCall(harness.manager, 0);
      expect(parameters).toEqual(['onboarding-1', 'accepted']);
      expect(result[0]).toEqual({
        key: 'eu-b2c-terms',
        type: 'terms_and_conditions',
        latestAgreementId: 'agreement-version-2',
        latestVersion: 2,
        acceptedVersion: 1,
        acceptedAt: new Date('2026-02-01T00:00:00.000Z'),
      });
      expect(result[1].acceptedVersion).toBeNull();
    });
  });
});
