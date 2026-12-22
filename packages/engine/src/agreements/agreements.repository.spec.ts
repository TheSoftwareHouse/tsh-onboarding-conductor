import { EntityManager, Repository } from 'typeorm';
import { AgreementsRepository } from './agreements.repository';
import { AgreementEntity } from './entity/agreement.entity';
import { AgreementVersionEntity } from './entity/agreement-version.entity';
import { AgreementTypeMismatchException } from './errors/agreement-type-mismatch.exception';
import { AgreementVersionMismatchException } from './errors/agreement-version-mismatch.exception';

describe('AgreementsRepository', () => {
  const publishedAt = new Date('2026-09-01T10:00:00.000Z');
  const createdAt = new Date('2026-09-01T10:00:00.000Z');

  const createHarness = () => {
    const agreementRepositoryMock = {
      findOne: jest.fn().mockResolvedValue(null),
    } as unknown as Repository<AgreementEntity>;
    const agreementVersionRepositoryMock = {
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(),
    } as unknown as Repository<AgreementVersionEntity>;
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn().mockImplementation((entity: unknown) => {
        if (entity === AgreementEntity) {
          return agreementRepositoryMock;
        }

        return agreementVersionRepositoryMock;
      }),
    } as unknown as EntityManager;

    return {
      sut: new AgreementsRepository(),
      manager,
      agreementRepositoryMock,
      agreementVersionRepositoryMock,
    };
  };

  const createQueryBuilderMock = (rows: AgreementVersionEntity[], total: number) => {
    const countQueryBuilder = { getCount: jest.fn().mockResolvedValue(total) };

    return {
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      clone: jest.fn().mockReturnValue(countQueryBuilder),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(rows),
    };
  };

  describe('createNextVersion', () => {
    it('publishes the first version of a new family as version 1', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock)
        .mockResolvedValueOnce(undefined) // family insert
        .mockResolvedValueOnce([
          { id: 'agreement-1', type: 'terms_and_conditions', current_version: null },
        ]) // re-read the family id and type
        .mockResolvedValueOnce([
          {
            agreement_version_id: 'agreement-version-1',
            agreement_id: 'agreement-1',
            version: 1,
            published_at: publishedAt,
            created_at: createdAt,
          },
        ]) // version insert
        .mockResolvedValueOnce(undefined); // pointer update

      const agreement = await harness.sut.createNextVersion(
        harness.manager,
        'organization-1',
        'eu-b2c-terms',
        'terms_and_conditions',
      );

      expect(agreement).toBeInstanceOf(AgreementVersionEntity);
      expect(agreement.agreementVersionId).toBe('agreement-version-1');
      expect(agreement.version).toBe(1);
      expect(agreement.agreement).toEqual(
        Object.assign(new AgreementEntity(), {
          id: 'agreement-1',
          key: 'eu-b2c-terms',
          type: 'terms_and_conditions',
        }),
      );

      expect(harness.manager.query).toHaveBeenCalledTimes(4);

      const [familyInsertSql] = (harness.manager.query as jest.Mock).mock.calls[0];
      expect(familyInsertSql).toContain('INSERT INTO agreements');
      expect(familyInsertSql).toContain('organization_id');
      expect((harness.manager.query as jest.Mock).mock.calls[0][1]).toEqual([
        expect.any(String),
        'eu-b2c-terms',
        'terms_and_conditions',
        'organization-1',
      ]);
      expect(familyInsertSql).toContain(
        'ON CONFLICT ON CONSTRAINT uq_agreements_organization_key DO NOTHING',
      );

      const [reReadSql, reReadParameters] = (harness.manager.query as jest.Mock).mock.calls[1];
      expect(reReadSql).toContain('FROM agreements a');
      expect(reReadSql).toContain('MAX(v.version)');
      expect(reReadSql).toContain('a.organization_id = $1::text');
      expect(reReadParameters).toEqual(['organization-1', 'eu-b2c-terms']);

      const [versionInsertSql, versionInsertParameters] = (harness.manager.query as jest.Mock).mock
        .calls[2];
      expect(versionInsertSql).toContain('INSERT INTO agreement_versions');
      expect(versionInsertSql).toContain('COALESCE(MAX(existing.version), 0) + 1');
      expect(versionInsertParameters[1]).toBe('agreement-1');

      const [pointerUpdateSql, pointerUpdateParameters] = (harness.manager.query as jest.Mock).mock
        .calls[3];
      expect(pointerUpdateSql).toContain('UPDATE agreements SET current_version_id');
      expect(pointerUpdateParameters).toEqual(['agreement-version-1', 'agreement-1']);
    });

    it('takes the next version of an existing family from MAX + 1 in the insert itself', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce([
          { id: 'agreement-1', type: 'terms_and_conditions', current_version: 3 },
        ])
        .mockResolvedValueOnce([
          {
            agreement_version_id: 'agreement-version-4',
            agreement_id: 'agreement-1',
            version: 4,
            published_at: publishedAt,
            created_at: createdAt,
          },
        ])
        .mockResolvedValueOnce(undefined);

      const agreement = await harness.sut.createNextVersion(
        harness.manager,
        'organization-1',
        'eu-b2c-terms',
        'terms_and_conditions',
      );

      expect(agreement.version).toBe(4);
      expect(harness.manager.query).toHaveBeenCalledTimes(4);
    });

    it('refuses a requested type that disagrees with the stored family, after the insert and before any version is written', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock)
        .mockResolvedValueOnce(undefined) // family insert, no-op: the key already exists
        .mockResolvedValueOnce([
          { id: 'agreement-1', type: 'terms_and_conditions', current_version: 1 },
        ]); // the stored type, whichever insert won it

      await expect(
        harness.sut.createNextVersion(
          harness.manager,
          'organization-1',
          'eu-b2c-terms',
          'privacy_notice', // the caller's requested type disagrees with what is actually stored
        ),
      ).rejects.toThrow(AgreementTypeMismatchException);

      // Two statements ran — the insert and the re-read — and no version row was attempted.
      expect(harness.manager.query).toHaveBeenCalledTimes(2);
    });

    describe('with expectedVersion', () => {
      const versionRow = (version: number) => ({
        agreement_version_id: `agreement-version-${version}`,
        agreement_id: 'agreement-1',
        version,
        published_at: publishedAt,
        created_at: createdAt,
      });
      const stubFamily = (
        harness: ReturnType<typeof createHarness>,
        currentVersion: number | null,
        type = 'terms_and_conditions',
      ) =>
        (harness.manager.query as jest.Mock)
          .mockResolvedValueOnce(undefined)
          .mockResolvedValueOnce([{ id: 'agreement-1', type, current_version: currentVersion }]);

      it('accepts 1 for a new family', async () => {
        const harness = createHarness();
        stubFamily(harness, null);
        (harness.manager.query as jest.Mock)
          .mockResolvedValueOnce([versionRow(1)])
          .mockResolvedValueOnce(undefined);

        const agreement = await harness.sut.createNextVersion(
          harness.manager,
          'organization-1',
          'eu-b2c-terms',
          'terms_and_conditions',
          1,
        );

        expect(agreement.version).toBe(1);
      });

      it('refuses 1 for an existing family, carrying its current version, before any version is written', async () => {
        const harness = createHarness();
        stubFamily(harness, 1);

        const failure = await harness.sut
          .createNextVersion(
            harness.manager,
            'organization-1',
            'eu-b2c-terms',
            'terms_and_conditions',
            1,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(AgreementVersionMismatchException);
        expect((failure as AgreementVersionMismatchException).getResponse()).toEqual({
          code: 'AGREEMENT_VERSION_MISMATCH',
          message: 'AGREEMENT_VERSION_MISMATCH',
          key: 'eu-b2c-terms',
          expectedVersion: 1,
          currentVersion: 1,
        });
        expect(harness.manager.query).toHaveBeenCalledTimes(2);
      });

      it('reports the version mismatch, not the type one, when both apply', async () => {
        const harness = createHarness();
        stubFamily(harness, 1, 'privacy_notice');

        await expect(
          harness.sut.createNextVersion(
            harness.manager,
            'organization-1',
            'eu-b2c-terms',
            'terms_and_conditions',
            1,
          ),
        ).rejects.toThrow(AgreementVersionMismatchException);
      });

      it('accepts the version that follows the current one', async () => {
        const harness = createHarness();
        stubFamily(harness, 1);
        (harness.manager.query as jest.Mock)
          .mockResolvedValueOnce([versionRow(2)])
          .mockResolvedValueOnce(undefined);

        const agreement = await harness.sut.createNextVersion(
          harness.manager,
          'organization-1',
          'eu-b2c-terms',
          'terms_and_conditions',
          2,
        );

        expect(agreement.version).toBe(2);
      });

      it('refuses a stale version', async () => {
        const harness = createHarness();
        stubFamily(harness, 3);

        await expect(
          harness.sut.createNextVersion(
            harness.manager,
            'organization-1',
            'eu-b2c-terms',
            'terms_and_conditions',
            2,
          ),
        ).rejects.toThrow(AgreementVersionMismatchException);
      });

      it('throws when the insert derived another version than the one read, leaving the pointer alone', async () => {
        const harness = createHarness();
        stubFamily(harness, 1); // read says the next is 2 ...
        (harness.manager.query as jest.Mock).mockResolvedValueOnce([versionRow(3)]); // ... a racer took 2

        const failure = await harness.sut
          .createNextVersion(
            harness.manager,
            'organization-1',
            'eu-b2c-terms',
            'terms_and_conditions',
            2,
          )
          .catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(AgreementVersionMismatchException);
        expect((failure as AgreementVersionMismatchException).getResponse()).toMatchObject({
          currentVersion: 2,
        });
        expect(harness.manager.query).toHaveBeenCalledTimes(3);
      });
    });
  });

  describe('findLatestForKeys', () => {
    it('resolves the latest version of several families through the current-version pointer', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        {
          key: 'eu-b2c-privacy',
          type: 'privacy_notice',
          agreement_version_id: 'privacy-version-1',
          agreement_id: 'agreement-privacy',
          version: 1,
          published_at: publishedAt,
          created_at: createdAt,
        },
        {
          key: 'eu-b2c-terms',
          type: 'terms_and_conditions',
          agreement_version_id: 'agreement-version-3',
          agreement_id: 'agreement-1',
          version: 3,
          published_at: publishedAt,
          created_at: createdAt,
        },
      ]);

      const latestByKey = await harness.sut.findLatestForKeys(harness.manager, 'organization-1', [
        'eu-b2c-terms',
        'eu-b2c-privacy',
        'eu-b2c-marketing',
      ]);

      expect(harness.manager.query).toHaveBeenCalledTimes(1);

      const [sql, parameters] = (harness.manager.query as jest.Mock).mock.calls[0];
      expect(sql).toContain('agreement.current_version_id');
      expect(sql).toContain('agreement.organization_id = $1::text');
      expect(parameters).toEqual([
        'organization-1',
        ['eu-b2c-terms', 'eu-b2c-privacy', 'eu-b2c-marketing'],
      ]);

      expect([...latestByKey.keys()].sort()).toEqual(['eu-b2c-privacy', 'eu-b2c-terms']);
      const terms = latestByKey.get('eu-b2c-terms');
      expect(terms?.version).toBe(3);
      expect(terms?.agreementVersionId).toBe('agreement-version-3');
      expect(terms?.agreement).toEqual(
        Object.assign(new AgreementEntity(), {
          id: 'agreement-1',
          key: 'eu-b2c-terms',
          type: 'terms_and_conditions',
        }),
      );
      expect(latestByKey.has('eu-b2c-marketing')).toBe(false);
    });

    it('queries nothing when no key was asked for', async () => {
      const harness = createHarness();

      const latestByKey = await harness.sut.findLatestForKeys(
        harness.manager,
        'organization-1',
        [],
      );

      expect(latestByKey.size).toBe(0);
      expect(harness.manager.query).not.toHaveBeenCalled();
    });
  });

  describe('findForOnboarding', () => {
    it("prefers the onboarding's linked version and falls back to the current one", async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock).mockResolvedValue([
        {
          key: 'eu-b2c-terms',
          type: 'terms_and_conditions',
          agreement_version_id: 'agreement-version-1',
          agreement_id: 'agreement-1',
          version: 1,
          published_at: publishedAt,
          created_at: createdAt,
        },
      ]);

      const byKey = await harness.sut.findForOnboarding(
        harness.manager,
        'organization-1',
        'onboarding-1',
        ['eu-b2c-terms', 'eu-b2c-marketing'],
      );

      const [sql, parameters] = (harness.manager.query as jest.Mock).mock.calls[0];
      expect(sql).toContain('LEFT JOIN onboarding_agreements link');
      expect(sql).toContain('agreement.current_version_id');
      expect(sql).toContain('(link.onboarding_id IS NOT NULL) DESC, version.version DESC');
      expect(sql).toContain('agreement.organization_id = $1::text');
      expect(parameters).toEqual([
        'organization-1',
        ['eu-b2c-terms', 'eu-b2c-marketing'],
        'onboarding-1',
      ]);
      expect(byKey.get('eu-b2c-terms')?.agreementVersionId).toBe('agreement-version-1');
      expect(byKey.has('eu-b2c-marketing')).toBe(false);
    });

    it('queries nothing when no key was asked for', async () => {
      const harness = createHarness();

      const byKey = await harness.sut.findForOnboarding(
        harness.manager,
        'organization-1',
        'onboarding-1',
        [],
      );

      expect(byKey.size).toBe(0);
      expect(harness.manager.query).not.toHaveBeenCalled();
    });
  });

  describe('findFamilyByKey', () => {
    it('returns the family row, or undefined for an unknown key', async () => {
      const harness = createHarness();
      const family = Object.assign(new AgreementEntity(), { id: 'agreement-1' });
      (harness.agreementRepositoryMock.findOne as jest.Mock).mockResolvedValueOnce(family);

      await expect(
        harness.sut.findFamilyByKey(harness.manager, 'organization-1', 'eu-b2c-terms'),
      ).resolves.toBe(family);
      expect(harness.agreementRepositoryMock.findOne).toHaveBeenCalledWith({
        where: { organizationId: 'organization-1', key: 'eu-b2c-terms' },
      });
      await expect(
        harness.sut.findFamilyByKey(harness.manager, 'organization-1', 'missing'),
      ).resolves.toBeUndefined();
    });

    it('does not find a family of another organization', async () => {
      const harness = createHarness();

      await expect(
        harness.sut.findFamilyByKey(harness.manager, 'organization-2', 'eu-b2c-terms'),
      ).resolves.toBeUndefined();
      expect(harness.agreementRepositoryMock.findOne).toHaveBeenCalledWith({
        where: { organizationId: 'organization-2', key: 'eu-b2c-terms' },
      });
    });
  });

  describe('listFamilies', () => {
    it('binds an escaped search and the type, and maps the counts', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock)
        .mockResolvedValueOnce([{ total: '1' }])
        .mockResolvedValueOnce([
          {
            key: 'eu_terms',
            type: 'terms_and_conditions',
            current_version: 2,
            version_count: '2',
            last_published_at: publishedAt,
          },
        ]);

      const result = await harness.sut.listFamilies(harness.manager, 'organization-1', {
        search: 'eu_%',
        type: 'terms_and_conditions',
        page: 2,
        limit: 5,
      });

      const [[countSql, countParameters], [pageSql, pageParameters]] = (
        harness.manager.query as jest.Mock
      ).mock.calls;

      expect(countSql).toContain('a.organization_id = $1::text');
      expect(countSql).toContain('a.key ILIKE $2');
      expect(countSql).toContain('a.type = $3::varchar');
      expect(countParameters).toEqual(['organization-1', '%eu\\_\\%%', 'terms_and_conditions']);
      expect(pageSql).toContain('ORDER BY a.key ASC');
      expect(pageParameters).toEqual([
        'organization-1',
        '%eu\\_\\%%',
        'terms_and_conditions',
        5,
        5,
      ]);
      expect(result).toEqual({
        items: [
          {
            key: 'eu_terms',
            type: 'terms_and_conditions',
            currentVersion: 2,
            versionCount: 2,
            lastPublishedAt: publishedAt,
          },
        ],
        total: 1,
        page: 2,
        limit: 5,
        totalPages: 1,
      });
    });

    it('applies no filter and the default window when none was named', async () => {
      const harness = createHarness();
      (harness.manager.query as jest.Mock)
        .mockResolvedValueOnce([{ total: '0' }])
        .mockResolvedValueOnce([]);

      const result = await harness.sut.listFamilies(harness.manager, 'organization-1');

      const [[, countParameters], [, pageParameters]] = (harness.manager.query as jest.Mock).mock
        .calls;

      expect(countParameters).toEqual(['organization-1']);
      expect(pageParameters).toEqual(['organization-1', 20, 0]);
      expect(result).toEqual({ items: [], total: 0, page: 1, limit: 20, totalPages: 0 });
    });
  });

  describe('listVersions', () => {
    it('lists one family versions newest first within the window', async () => {
      const harness = createHarness();
      const rows = [Object.assign(new AgreementVersionEntity(), { agreementVersionId: 'a' })];
      const queryBuilder = {
        ...createQueryBuilderMock(rows, 1),
        where: jest.fn().mockReturnThis(),
      };
      (harness.agreementVersionRepositoryMock.createQueryBuilder as jest.Mock).mockReturnValue(
        queryBuilder,
      );

      const result = await harness.sut.listVersions(harness.manager, 'agreement-1', {
        page: 3,
        limit: 5,
      });

      expect(queryBuilder.where).toHaveBeenCalledWith('version.agreementId = :agreementId', {
        agreementId: 'agreement-1',
      });
      expect(queryBuilder.orderBy).toHaveBeenCalledWith('version.version', 'DESC');
      expect(queryBuilder.skip).toHaveBeenCalledWith(10);
      expect(queryBuilder.take).toHaveBeenCalledWith(5);
      expect(result.items).toBe(rows);
    });
  });
});
