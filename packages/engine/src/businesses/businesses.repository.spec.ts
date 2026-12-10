import { EntityManager, In, IsNull, Not } from 'typeorm';
import { BusinessesRepository } from './businesses.repository';
import { BusinessEntity } from './entity/business.entity';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { BusinessExternalIdTakenError } from './errors/business-external-id-taken.error';

describe('BusinessesRepository', () => {
  const createHarness = (save: jest.Mock = jest.fn(async (entity: unknown) => entity)) => {
    const findOne = jest.fn();
    const repository = {
      create: jest.fn((entity: Partial<BusinessEntity>) => entity),
      save,
      findOne,
    };
    const getRepository = jest.fn().mockReturnValue(repository);
    const manager = { getRepository } as unknown as EntityManager;

    return { sut: new BusinessesRepository(), manager, getRepository, repository, findOne };
  };

  describe('lockExternalId', () => {
    it('takes a transaction-scoped advisory lock in the business namespace', async () => {
      const { sut } = createHarness();
      const query = jest.fn().mockResolvedValue([]);

      await sut.lockExternalId({ query } as unknown as EntityManager, 'org-1', 'erp-1');

      expect(query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        'business-external-id:org-1:erp-1',
      ]);
    });

    it('keys two external ids of one organization differently', async () => {
      const { sut } = createHarness();
      const query = jest.fn().mockResolvedValue([]);
      const manager = { query } as unknown as EntityManager;

      await sut.lockExternalId(manager, 'org-1', 'erp-1');
      await sut.lockExternalId(manager, 'org-1', 'erp-2');

      expect(query.mock.calls[0][1]).not.toEqual(query.mock.calls[1][1]);
    });
  });

  describe('create', () => {
    it('saves a business with a new id in the given organization', async () => {
      const { sut, manager, getRepository, repository } = createHarness();

      const business = await sut.create(manager, { organizationId: 'org-1', externalId: 'erp-1' });

      expect(getRepository).toHaveBeenCalledWith(BusinessEntity);
      expect(business).toMatchObject({ organizationId: 'org-1', externalId: 'erp-1' });
      expect(business.id).toEqual(expect.any(String));
      expect(repository.save).toHaveBeenCalledTimes(1);
    });

    it('maps a violation of the external id unique index to BusinessExternalIdTakenError', async () => {
      const { sut, manager } = createHarness(
        jest.fn().mockRejectedValue({
          driverError: { code: '23505', constraint: 'uq_businesses_organization_external_id' },
        }),
      );

      await expect(
        sut.create(manager, { organizationId: 'org-1', externalId: 'erp-1' }),
      ).rejects.toBeInstanceOf(BusinessExternalIdTakenError);
    });

    it('rethrows any other failure unchanged', async () => {
      const failure = new Error('boom');
      const { sut, manager } = createHarness(jest.fn().mockRejectedValue(failure));

      await expect(sut.create(manager, { organizationId: 'org-1', externalId: null })).rejects.toBe(
        failure,
      );
    });

    it('does not treat another unique violation as the external id being taken', async () => {
      const failure = { driverError: { code: '23505', constraint: 'pk_businesses' } };
      const { sut, manager } = createHarness(jest.fn().mockRejectedValue(failure));

      await expect(sut.create(manager, { organizationId: 'org-1', externalId: null })).rejects.toBe(
        failure,
      );
    });
  });

  describe('findByExternalId', () => {
    it('looks the business up within the organization', async () => {
      const { sut, manager, findOne } = createHarness();
      const business = { id: 'b-1' };
      findOne.mockResolvedValue(business);

      await expect(sut.findByExternalId(manager, 'org-1', 'erp-1')).resolves.toBe(business);
      expect(findOne).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', externalId: 'erp-1' },
      });
    });

    it.each([[null], ['']])('returns null without a query for the id %p', async (externalId) => {
      const { sut, manager, findOne } = createHarness();

      await expect(sut.findByExternalId(manager, 'org-1', externalId)).resolves.toBeNull();
      expect(findOne).not.toHaveBeenCalled();
    });
  });

  describe('findById', () => {
    it('looks the business up within the organization', async () => {
      const { sut, manager, findOne } = createHarness();
      const business = { id: 'b-1' };
      findOne.mockResolvedValue(business);

      await expect(sut.findById(manager, 'org-1', 'b-1')).resolves.toBe(business);
      expect(findOne).toHaveBeenCalledWith({ where: { organizationId: 'org-1', id: 'b-1' } });
    });

    it.each(['pessimistic_write', 'pessimistic_read'] as const)(
      'takes a %s row lock when asked',
      async (mode) => {
        const { sut, manager, findOne } = createHarness();
        findOne.mockResolvedValue({ id: 'b-1' });

        await sut.findById(manager, 'org-1', 'b-1', mode);

        expect(findOne).toHaveBeenCalledWith({
          where: { organizationId: 'org-1', id: 'b-1' },
          lock: { mode },
        });
      },
    );

    it.each([[null], [undefined], ['']])(
      'returns null without a query for the id %p',
      async (id) => {
        const { sut, manager, findOne } = createHarness();

        await expect(sut.findById(manager, 'org-1', id as unknown as string)).resolves.toBeNull();
        expect(findOne).not.toHaveBeenCalled();
      },
    );
  });

  describe('isExternalIdClaimed', () => {
    const createClaimHarness = (businessHolds: boolean, onboardingHolds: boolean) => {
      const businesses = { exists: jest.fn().mockResolvedValue(businessHolds) };
      const onboardings = { exists: jest.fn().mockResolvedValue(onboardingHolds) };
      const manager = {
        getRepository: jest.fn((entity: unknown) =>
          entity === BusinessEntity ? businesses : onboardings,
        ),
      } as unknown as EntityManager;

      return { sut: new BusinessesRepository(), manager, businesses, onboardings };
    };

    it('is claimed by a business of the organization, without looking at onboardings', async () => {
      const { sut, manager, businesses, onboardings } = createClaimHarness(true, false);

      await expect(sut.isExternalIdClaimed(manager, 'org-1', 'erp-1')).resolves.toBe(true);

      expect(businesses.exists).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', externalId: 'erp-1' },
      });
      expect(onboardings.exists).not.toHaveBeenCalled();
    });

    it('is claimed by an unfinished onboarding of the organization that has no business', async () => {
      const { sut, manager, onboardings } = createClaimHarness(false, true);

      await expect(sut.isExternalIdClaimed(manager, 'org-1', 'erp-1')).resolves.toBe(true);

      expect(onboardings.exists).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          businessExternalId: 'erp-1',
          businessId: IsNull(),
          status: Not(In(['approved', 'rejected', 'invalid'])),
        },
      });
    });

    it('is not claimed when neither a business nor such an onboarding holds it', async () => {
      const { sut, manager } = createClaimHarness(false, false);

      await expect(sut.isExternalIdClaimed(manager, 'org-1', 'erp-1')).resolves.toBe(false);
    });
  });

  describe('list', () => {
    const createListHarness = () => {
      const queryBuilder = {
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        clone: jest.fn(),
        getCount: jest.fn().mockResolvedValue(5),
        getMany: jest.fn().mockResolvedValue([{ id: 'b-2' }, { id: 'b-1' }]),
      };
      queryBuilder.clone.mockReturnValue(queryBuilder);
      const manager = {
        getRepository: jest.fn().mockReturnValue({
          createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
        }),
      } as unknown as EntityManager;

      return { sut: new BusinessesRepository(), manager, queryBuilder };
    };

    it('lists the organization newest first and paginates', async () => {
      const { sut, manager, queryBuilder } = createListHarness();

      const result = await sut.list(manager, 'org-1', { page: 2, limit: 2 });

      expect(queryBuilder.where).toHaveBeenCalledWith('business.organizationId = :organizationId', {
        organizationId: 'org-1',
      });
      expect(queryBuilder.orderBy).toHaveBeenCalledWith('business.createdAt', 'DESC');
      expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('business.id', 'DESC');
      expect(queryBuilder.andWhere).not.toHaveBeenCalled();
      expect(queryBuilder.skip).toHaveBeenCalledWith(2);
      expect(queryBuilder.take).toHaveBeenCalledWith(2);
      expect(result).toMatchObject({ total: 5, page: 2, limit: 2, totalPages: 3 });
      expect(result.items).toHaveLength(2);
    });

    it('filters by external id when one is given', async () => {
      const { sut, manager, queryBuilder } = createListHarness();

      await sut.list(manager, 'org-1', { externalId: 'erp-1' });

      expect(queryBuilder.andWhere).toHaveBeenCalledWith('business.externalId = :externalId', {
        externalId: 'erp-1',
      });
    });
  });

  describe('findOnboardings', () => {
    it('scopes to the organization and the business, newest first', async () => {
      const rows = [{ id: 'o-1', workflowKey: 'kyb', workflowVersion: 2, status: 'approved' }];
      const queryBuilder = {
        innerJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(rows),
      };
      const manager = {
        getRepository: jest.fn().mockReturnValue({
          createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
        }),
      } as unknown as EntityManager;

      await expect(
        new BusinessesRepository().findOnboardings(manager, 'org-1', 'b-1'),
      ).resolves.toBe(rows);

      expect(manager.getRepository).toHaveBeenCalledWith(OnboardingEntity);
      expect(queryBuilder.where).toHaveBeenCalledWith(
        'onboarding.organizationId = :organizationId',
        { organizationId: 'org-1' },
      );
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('onboarding.businessId = :businessId', {
        businessId: 'b-1',
      });
      expect(queryBuilder.addSelect).toHaveBeenCalledWith('workflow.key', 'workflowKey');
      expect(queryBuilder.addSelect).toHaveBeenCalledWith('version.version', 'workflowVersion');
      expect(queryBuilder.orderBy).toHaveBeenCalledWith('onboarding.createdAt', 'DESC');
    });
  });
});
