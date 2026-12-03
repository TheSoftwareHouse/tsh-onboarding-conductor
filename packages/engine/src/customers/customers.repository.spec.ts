import { EntityManager } from 'typeorm';
import { CustomersRepository } from './customers.repository';
import { CustomerEntity } from './entity/customer.entity';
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
});
