import { EntityManager, In, IsNull, Not } from 'typeorm';
import { CustomersRepository } from './customers.repository';
import { CustomerEntity } from './entity/customer.entity';
import { OnboardingAgreementEntity } from '../onboardings/entity/onboarding-agreement.entity';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { CustomerExternalIdTakenError } from './errors/customer-external-id-taken.error';

describe('CustomersRepository', () => {
  const createHarness = (save: jest.Mock = jest.fn(async (entity: unknown) => entity)) => {
    const findOne = jest.fn();
    const repository = {
      create: jest.fn((entity: Partial<CustomerEntity>) => entity),
      save,
      findOne,
    };
    const getRepository = jest.fn().mockReturnValue(repository);
    const manager = { getRepository } as unknown as EntityManager;

    return { sut: new CustomersRepository(), manager, getRepository, repository, findOne };
  };

  describe('lockExternalId', () => {
    it('takes a transaction-scoped advisory lock keyed by organization and external id', async () => {
      const { sut } = createHarness();
      const query = jest.fn().mockResolvedValue([]);

      await sut.lockExternalId({ query } as unknown as EntityManager, 'org-1', 'crm-1');

      expect(query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        'customer-external-id:org-1:crm-1',
      ]);
    });

    it('keys two external ids of one organization differently', async () => {
      const { sut } = createHarness();
      const query = jest.fn().mockResolvedValue([]);
      const manager = { query } as unknown as EntityManager;

      await sut.lockExternalId(manager, 'org-1', 'crm-1');
      await sut.lockExternalId(manager, 'org-1', 'crm-2');

      expect(query.mock.calls[0][1]).not.toEqual(query.mock.calls[1][1]);
    });
  });

  describe('lockCustomerVerification', () => {
    it('takes a transaction-scoped advisory lock keyed by customer', async () => {
      const { sut } = createHarness();
      const query = jest.fn().mockResolvedValue([]);

      await sut.lockCustomerVerification({ query } as unknown as EntityManager, 'customer-1');

      expect(query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        'customer-verification:customer-1',
      ]);
    });
  });

  describe('create', () => {
    it('saves a customer with a new id in the given organization', async () => {
      const { sut, manager, getRepository, repository } = createHarness();

      const customer = await sut.create(manager, { organizationId: 'org-1', externalId: 'crm-1' });

      expect(getRepository).toHaveBeenCalledWith(CustomerEntity);
      expect(customer).toMatchObject({ organizationId: 'org-1', externalId: 'crm-1' });
      expect(customer.id).toEqual(expect.any(String));
      expect(repository.save).toHaveBeenCalledTimes(1);
    });

    it('maps a violation of the external id unique index to CustomerExternalIdTakenError', async () => {
      const { sut, manager } = createHarness(
        jest.fn().mockRejectedValue({
          driverError: { code: '23505', constraint: 'uq_customers_organization_external_id' },
        }),
      );

      await expect(
        sut.create(manager, { organizationId: 'org-1', externalId: 'crm-1' }),
      ).rejects.toBeInstanceOf(CustomerExternalIdTakenError);
    });

    it('rethrows any other failure unchanged', async () => {
      const failure = new Error('boom');
      const { sut, manager } = createHarness(jest.fn().mockRejectedValue(failure));

      await expect(sut.create(manager, { organizationId: 'org-1', externalId: null })).rejects.toBe(
        failure,
      );
    });

    it('does not treat another unique violation as the external id being taken', async () => {
      const failure = { driverError: { code: '23505', constraint: 'pk_customers' } };
      const { sut, manager } = createHarness(jest.fn().mockRejectedValue(failure));

      await expect(sut.create(manager, { organizationId: 'org-1', externalId: null })).rejects.toBe(
        failure,
      );
    });
  });

  describe('findByExternalId', () => {
    it('looks the customer up within the organization', async () => {
      const { sut, manager, findOne } = createHarness();
      const customer = { id: 'c-1' };
      findOne.mockResolvedValue(customer);

      await expect(sut.findByExternalId(manager, 'org-1', 'crm-1')).resolves.toBe(customer);
      expect(findOne).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', externalId: 'crm-1' },
      });
    });

    it.each([[null], ['']])('returns null without a query for the id %p', async (externalId) => {
      const { sut, manager, findOne } = createHarness();

      await expect(sut.findByExternalId(manager, 'org-1', externalId)).resolves.toBeNull();
      expect(findOne).not.toHaveBeenCalled();
    });

    it('returns null when no customer has it', async () => {
      const { sut, manager, findOne } = createHarness();
      findOne.mockResolvedValue(null);

      await expect(sut.findByExternalId(manager, 'org-1', 'nope')).resolves.toBeNull();
    });
  });

  describe('findById', () => {
    it('looks the customer up within the organization', async () => {
      const { sut, manager, findOne } = createHarness();
      const customer = { id: 'c-1' };
      findOne.mockResolvedValue(customer);

      await expect(sut.findById(manager, 'org-1', 'c-1')).resolves.toBe(customer);
      expect(findOne).toHaveBeenCalledWith({ where: { organizationId: 'org-1', id: 'c-1' } });
    });

    it.each(['pessimistic_write', 'pessimistic_read'] as const)(
      'takes a %s row lock when asked',
      async (mode) => {
        const { sut, manager, findOne } = createHarness();
        findOne.mockResolvedValue({ id: 'c-1' });

        await sut.findById(manager, 'org-1', 'c-1', mode);

        expect(findOne).toHaveBeenCalledWith({
          where: { organizationId: 'org-1', id: 'c-1' },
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

    it('returns null when no customer of the organization has it', async () => {
      const { sut, manager, findOne } = createHarness();
      findOne.mockResolvedValue(null);

      await expect(sut.findById(manager, 'org-1', 'c-1')).resolves.toBeNull();
    });
  });

  describe('isExternalIdClaimed', () => {
    const createClaimHarness = (customerHolds: boolean, onboardingHolds: boolean) => {
      const customers = { exists: jest.fn().mockResolvedValue(customerHolds) };
      const onboardings = { exists: jest.fn().mockResolvedValue(onboardingHolds) };
      const manager = {
        getRepository: jest.fn((entity: unknown) =>
          entity === CustomerEntity ? customers : onboardings,
        ),
      } as unknown as EntityManager;

      return { sut: new CustomersRepository(), manager, customers, onboardings };
    };

    it('is claimed by a customer of the organization, without looking at onboardings', async () => {
      const { sut, manager, customers, onboardings } = createClaimHarness(true, false);

      await expect(sut.isExternalIdClaimed(manager, 'org-1', 'crm-1')).resolves.toBe(true);

      expect(customers.exists).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', externalId: 'crm-1' },
      });
      expect(onboardings.exists).not.toHaveBeenCalled();
    });

    it('is claimed by an unfinished onboarding of the organization that has no customer', async () => {
      const { sut, manager, onboardings } = createClaimHarness(false, true);

      await expect(sut.isExternalIdClaimed(manager, 'org-1', 'crm-1')).resolves.toBe(true);

      expect(onboardings.exists).toHaveBeenCalledWith({
        where: {
          organizationId: 'org-1',
          customerExternalId: 'crm-1',
          customerId: IsNull(),
          status: Not(In(['approved', 'rejected', 'invalid'])),
        },
      });
    });

    it('is not claimed when neither a customer nor such an onboarding holds it', async () => {
      const { sut, manager } = createClaimHarness(false, false);

      await expect(sut.isExternalIdClaimed(manager, 'org-1', 'crm-1')).resolves.toBe(false);
    });
  });

  describe('updateExternalId', () => {
    it('saves the customer with the new external id', async () => {
      const { sut, manager, repository } = createHarness();
      const customer = { id: 'c-1', externalId: 'old' } as CustomerEntity;

      await expect(sut.updateExternalId(manager, customer, 'new')).resolves.toMatchObject({
        id: 'c-1',
        externalId: 'new',
      });
      expect(repository.save).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'new' }));
    });

    it('clears the external id with null', async () => {
      const { sut, manager } = createHarness();
      const customer = { id: 'c-1', externalId: 'old' } as CustomerEntity;

      await expect(sut.updateExternalId(manager, customer, null)).resolves.toMatchObject({
        externalId: null,
      });
    });

    it('maps a violation of the external id unique index to CustomerExternalIdTakenError', async () => {
      const { sut, manager } = createHarness(
        jest.fn().mockRejectedValue({
          driverError: { code: '23505', constraint: 'uq_customers_organization_external_id' },
        }),
      );

      await expect(
        sut.updateExternalId(manager, { id: 'c-1' } as CustomerEntity, 'taken'),
      ).rejects.toBeInstanceOf(CustomerExternalIdTakenError);
    });

    it('rethrows any other failure unchanged', async () => {
      const failure = new Error('boom');
      const { sut, manager } = createHarness(jest.fn().mockRejectedValue(failure));

      await expect(
        sut.updateExternalId(manager, { id: 'c-1' } as CustomerEntity, 'x'),
      ).rejects.toBe(failure);
    });
  });

  describe('rewriteOpenOnboardingsExternalId', () => {
    it('updates only the unfinished onboardings of the customer and returns the count', async () => {
      const update = jest.fn().mockResolvedValue({ affected: 2 });
      const getRepository = jest.fn().mockReturnValue({ update });
      const manager = { getRepository } as unknown as EntityManager;

      await expect(
        new CustomersRepository().rewriteOpenOnboardingsExternalId(manager, 'c-1', 'new'),
      ).resolves.toBe(2);

      expect(getRepository).toHaveBeenCalledWith(OnboardingEntity);
      expect(update).toHaveBeenCalledWith(
        { customerId: 'c-1', status: Not(In(['approved', 'rejected', 'invalid'])) },
        { customerExternalId: 'new' },
      );
    });

    it('returns 0 when the driver reports no affected count', async () => {
      const update = jest.fn().mockResolvedValue({});
      const manager = {
        getRepository: jest.fn().mockReturnValue({ update }),
      } as unknown as EntityManager;

      await expect(
        new CustomersRepository().rewriteOpenOnboardingsExternalId(manager, 'c-1', null),
      ).resolves.toBe(0);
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
        getMany: jest.fn().mockResolvedValue([{ id: 'c-2' }, { id: 'c-1' }]),
      };
      queryBuilder.clone.mockReturnValue(queryBuilder);
      const manager = {
        getRepository: jest.fn().mockReturnValue({
          createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
        }),
      } as unknown as EntityManager;

      return { sut: new CustomersRepository(), manager, queryBuilder };
    };

    it('lists the organization newest first and paginates', async () => {
      const { sut, manager, queryBuilder } = createListHarness();

      const result = await sut.list(manager, 'org-1', { page: 2, limit: 2 });

      expect(queryBuilder.where).toHaveBeenCalledWith('customer.organizationId = :organizationId', {
        organizationId: 'org-1',
      });
      expect(queryBuilder.orderBy).toHaveBeenCalledWith('customer.createdAt', 'DESC');
      expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('customer.id', 'DESC');
      expect(queryBuilder.andWhere).not.toHaveBeenCalled();
      expect(queryBuilder.skip).toHaveBeenCalledWith(2);
      expect(queryBuilder.take).toHaveBeenCalledWith(2);
      expect(result).toMatchObject({ total: 5, page: 2, limit: 2, totalPages: 3 });
      expect(result.items).toHaveLength(2);
    });

    it('filters by external id when one is given', async () => {
      const { sut, manager, queryBuilder } = createListHarness();

      await sut.list(manager, 'org-1', { externalId: 'crm-1' });

      expect(queryBuilder.andWhere).toHaveBeenCalledWith('customer.externalId = :externalId', {
        externalId: 'crm-1',
      });
    });

    it('matches the external id partially and adds no id comparison for a non-UUID search', async () => {
      const { sut, manager, queryBuilder } = createListHarness();

      await sut.list(manager, 'org-1', { search: '50%_a\\b' });

      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        "(customer.externalId ILIKE :pattern ESCAPE '\\')",
        { pattern: '%50\\%\\_a\\\\b%' },
      );
    });

    it('adds the id branch when the search is a UUID', async () => {
      const { sut, manager, queryBuilder } = createListHarness();
      const id = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

      await sut.list(manager, 'org-1', { search: id });

      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        "(customer.externalId ILIKE :pattern ESCAPE '\\' OR customer.id = :search)",
        { pattern: `%${id}%`, search: id },
      );
    });

    it('combines the search with the external id filter', async () => {
      const { sut, manager, queryBuilder } = createListHarness();

      await sut.list(manager, 'org-1', { externalId: 'crm-1', search: 'crm' });

      expect(queryBuilder.andWhere).toHaveBeenCalledTimes(2);
    });
  });

  describe('findLatestOnboardings', () => {
    it('makes no query for an empty list', async () => {
      const { sut, manager, getRepository } = createHarness();

      const result = await sut.findLatestOnboardings(manager, 'org-1', []);

      expect(result.size).toBe(0);
      expect(getRepository).not.toHaveBeenCalled();
    });

    it('scopes to the organization and keys the newest onboarding by customer', async () => {
      const createdAt = new Date('2026-01-01T00:00:00Z');
      const queryBuilder = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        distinctOn: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        getRawMany: jest
          .fn()
          .mockResolvedValue([{ customerId: 'c-1', id: 'o-1', status: 'approved', createdAt }]),
      };
      const getRepository = jest
        .fn()
        .mockReturnValue({ createQueryBuilder: jest.fn().mockReturnValue(queryBuilder) });
      const manager = { getRepository } as unknown as EntityManager;
      const { sut } = createHarness();

      const result = await sut.findLatestOnboardings(manager, 'org-1', ['c-1', 'c-2']);

      expect(getRepository).toHaveBeenCalledWith(OnboardingEntity);
      expect(queryBuilder.where).toHaveBeenCalledWith(
        'onboarding.organizationId = :organizationId',
        { organizationId: 'org-1' },
      );
      expect(queryBuilder.andWhere).toHaveBeenCalledWith(
        'onboarding.customerId IN (:...customerIds)',
        { customerIds: ['c-1', 'c-2'] },
      );
      expect(result.get('c-1')).toEqual({ id: 'o-1', status: 'approved', createdAt });
      expect(result.has('c-2')).toBe(false);
    });
  });

  describe('customer reads', () => {
    const createBuilder = (rows: unknown[]) => ({
      innerJoin: jest.fn().mockReturnThis(),
      select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(rows),
    });
    const managerFor = (repository: object) =>
      ({ getRepository: jest.fn().mockReturnValue(repository) }) as unknown as EntityManager;

    it('findOnboardings scopes to the organization and the customer, newest first', async () => {
      const rows = [{ id: 'o-1', workflowKey: 'kyc', workflowVersion: 2, status: 'approved' }];
      const queryBuilder = createBuilder(rows);
      const manager = managerFor({ createQueryBuilder: jest.fn().mockReturnValue(queryBuilder) });

      await expect(
        new CustomersRepository().findOnboardings(manager, 'org-1', 'c-1'),
      ).resolves.toBe(rows);

      expect(manager.getRepository).toHaveBeenCalledWith(OnboardingEntity);
      expect(queryBuilder.where).toHaveBeenCalledWith(
        'onboarding.organizationId = :organizationId',
        { organizationId: 'org-1' },
      );
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('onboarding.customerId = :customerId', {
        customerId: 'c-1',
      });
      expect(queryBuilder.addSelect).toHaveBeenCalledWith('workflow.key', 'workflowKey');
      expect(queryBuilder.addSelect).toHaveBeenCalledWith('version.version', 'workflowVersion');
      expect(queryBuilder.orderBy).toHaveBeenCalledWith('onboarding.createdAt', 'DESC');
    });

    it('findAcceptedAgreements reads only accepted links, each with its own date', async () => {
      const rows = [
        { key: 'terms', type: 'terms_and_conditions', version: 2, onboardingId: 'o-2' },
        { key: 'terms', type: 'terms_and_conditions', version: 1, onboardingId: 'o-1' },
      ];
      const queryBuilder = createBuilder(rows);
      const manager = managerFor({ createQueryBuilder: jest.fn().mockReturnValue(queryBuilder) });

      await expect(
        new CustomersRepository().findAcceptedAgreements(manager, 'org-1', 'c-1'),
      ).resolves.toBe(rows);

      expect(manager.getRepository).toHaveBeenCalledWith(OnboardingAgreementEntity);
      expect(queryBuilder.where).toHaveBeenCalledWith(
        'onboarding.organizationId = :organizationId',
        { organizationId: 'org-1' },
      );
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('onboarding.customerId = :customerId', {
        customerId: 'c-1',
      });
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('link.status = :status', {
        status: 'accepted',
      });
      expect(queryBuilder.addSelect).toHaveBeenCalledWith('link.acceptedAt', 'acceptedAt');
      expect(queryBuilder.addSelect).toHaveBeenCalledWith('version.version', 'version');
      expect(queryBuilder.orderBy).toHaveBeenCalledWith('link.acceptedAt', 'DESC');
    });

    it('findEssentials reads the stored expiry and the distinct keys of the accepted agreements', async () => {
      const queryBuilder = {
        ...createBuilder([{ key: 'privacy' }, { key: 'terms' }]),
        distinct: jest.fn().mockReturnThis(),
      };
      const findOne = jest.fn().mockResolvedValue({ documentExpiry: { termless: true } });
      const manager = {
        getRepository: jest.fn((entity: unknown) =>
          entity === OnboardingAgreementEntity
            ? { createQueryBuilder: jest.fn().mockReturnValue(queryBuilder) }
            : { findOne },
        ),
      } as unknown as EntityManager;

      await expect(new CustomersRepository().findEssentials(manager, 'c-1')).resolves.toEqual({
        documentExpiry: { termless: true },
        acceptedAgreementKeys: ['privacy', 'terms'],
      });

      expect(findOne).toHaveBeenCalledWith({ where: { id: 'c-1' } });
      expect(queryBuilder.distinct).toHaveBeenCalledWith(true);
      expect(queryBuilder.where).toHaveBeenCalledWith('onboarding.customerId = :customerId', {
        customerId: 'c-1',
      });
      expect(queryBuilder.andWhere).toHaveBeenCalledWith('link.status = :status', {
        status: 'accepted',
      });
    });

    it('findEssentials reports an unknown expiry for a customer without one', async () => {
      const manager = {
        getRepository: jest.fn((entity: unknown) =>
          entity === OnboardingAgreementEntity
            ? {
                createQueryBuilder: jest
                  .fn()
                  .mockReturnValue({ ...createBuilder([]), distinct: jest.fn().mockReturnThis() }),
              }
            : { findOne: jest.fn().mockResolvedValue(null) },
        ),
      } as unknown as EntityManager;

      await expect(new CustomersRepository().findEssentials(manager, 'c-1')).resolves.toEqual({
        documentExpiry: null,
        acceptedAgreementKeys: [],
      });
    });

    it('setDocumentExpiry overwrites the value of that customer', async () => {
      const update = jest.fn().mockResolvedValue(undefined);
      const manager = managerFor({ update });

      await new CustomersRepository().setDocumentExpiry(manager, 'c-1', {
        expiresAt: '2030-01-31',
      });

      expect(update).toHaveBeenCalledWith(
        { id: 'c-1' },
        { documentExpiry: { expiresAt: '2030-01-31' } },
      );
    });

    it('setKeptData updates only the kept columns of that customer', async () => {
      const update = jest.fn().mockResolvedValue(undefined);
      const save = jest.fn();
      const manager = managerFor({ update, save });
      const keptAt = new Date('2026-07-20T10:00:00.000Z');

      await new CustomersRepository().setKeptData(manager, 'c-1', { plan: 'pro' }, keptAt);

      expect(update).toHaveBeenCalledWith(
        { id: 'c-1' },
        { keptData: { plan: 'pro' }, keptDataUpdatedAt: keptAt },
      );
      expect(save).not.toHaveBeenCalled();
    });

    it('findOnboardingsWithContext loads full rows of the organization and customer, newest first', async () => {
      const onboardings = [{ id: 'o-1' }];
      const find = jest.fn().mockResolvedValue(onboardings);
      const manager = managerFor({ find });

      await expect(
        new CustomersRepository().findOnboardingsWithContext(manager, 'org-1', 'c-1'),
      ).resolves.toBe(onboardings);

      expect(manager.getRepository).toHaveBeenCalledWith(OnboardingEntity);
      expect(find).toHaveBeenCalledWith({
        where: { organizationId: 'org-1', customerId: 'c-1' },
        relations: { workflowVersion: { workflow: true } },
        order: { createdAt: 'DESC', id: 'DESC' },
      });
    });
  });
});
