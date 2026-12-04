import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { CustomerExternalIdTakenException } from '../onboardings/errors/customer-external-id-taken.exception';
import { CustomerNotFoundException } from '../onboardings/errors/customer-not-found.exception';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { CustomersRepository } from './customers.repository';
import { CustomersService } from './customers.service';
import { CustomerEntity } from './entity/customer.entity';
import { CustomerExternalIdTakenError } from './errors/customer-external-id-taken.error';

const ORGANIZATION_ID = 'org-1';
const CUSTOMER_ID = '01912345-6789-7abc-8def-0123456789a1';

function createCustomer(externalId: string | null): CustomerEntity {
  return {
    id: CUSTOMER_ID,
    organizationId: ORGANIZATION_ID,
    externalId,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
  } as CustomerEntity;
}

function createSut() {
  const manager = {} as EntityManager;
  const dataSource = {
    manager,
    transaction: jest.fn((work: (m: EntityManager) => Promise<unknown>) => work(manager)),
  } as unknown as jest.Mocked<DataSource>;
  const customersRepository = {
    findById: jest.fn(),
    list: jest.fn(),
    findLatestOnboardings: jest.fn().mockResolvedValue(new Map()),
    lockExternalId: jest.fn(),
    isExternalIdClaimed: jest.fn().mockResolvedValue(false),
    updateExternalId: jest.fn((_m: EntityManager, customer: CustomerEntity, id: string | null) =>
      Promise.resolve({ ...customer, externalId: id }),
    ),
    rewriteOpenOnboardingsExternalId: jest.fn().mockResolvedValue(0),
  } as unknown as jest.Mocked<CustomersRepository>;
  const organizationsRepository = {
    getDefaultId: jest.fn().mockResolvedValue(ORGANIZATION_ID),
  } as unknown as jest.Mocked<OrganizationsRepository>;
  const auditService = { logCustomer: jest.fn() } as unknown as jest.Mocked<AuditService>;

  return {
    manager,
    customersRepository,
    auditService,
    sut: new CustomersService(
      dataSource,
      customersRepository,
      organizationsRepository,
      auditService,
    ),
  };
}

describe('CustomersService', () => {
  describe('get', () => {
    it('returns the customer of the organization', async () => {
      const { sut, customersRepository, manager } = createSut();
      const customer = createCustomer('X');
      customersRepository.findById.mockResolvedValue(customer);

      await expect(sut.get(CUSTOMER_ID)).resolves.toBe(customer);
      expect(customersRepository.findById).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        CUSTOMER_ID,
      );
    });

    it('answers 404 for an unknown id and for another organization, which look the same', async () => {
      const { sut, customersRepository } = createSut();
      customersRepository.findById.mockResolvedValue(null);

      await expect(sut.get(CUSTOMER_ID)).rejects.toBeInstanceOf(CustomerNotFoundException);
    });
  });

  describe('list', () => {
    it('lists the default organization with the filters given', async () => {
      const { sut, customersRepository, manager } = createSut();
      const page = { items: [], total: 0, page: 1, limit: 20, totalPages: 0 };
      customersRepository.list.mockResolvedValue(page);

      await expect(sut.list({ externalId: 'X', page: 1 })).resolves.toEqual(page);
      expect(customersRepository.list).toHaveBeenCalledWith(manager, ORGANIZATION_ID, {
        externalId: 'X',
        page: 1,
      });
    });

    it('pairs each customer with its newest onboarding, or none', async () => {
      const { sut, customersRepository, manager } = createSut();
      const withOnboarding = createCustomer('A');
      const without = { ...createCustomer('B'), id: 'c-2' } as CustomerEntity;
      const latest = { id: 'o-1', status: 'approved' as const, createdAt: new Date() };
      customersRepository.list.mockResolvedValue({
        items: [withOnboarding, without],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      customersRepository.findLatestOnboardings.mockResolvedValue(new Map([[CUSTOMER_ID, latest]]));

      const result = await sut.list({});

      expect(customersRepository.findLatestOnboardings).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        [CUSTOMER_ID, 'c-2'],
      );
      expect(result.items).toEqual([
        { customer: withOnboarding, latestOnboarding: latest },
        { customer: without, latestOnboarding: undefined },
      ]);
    });

    it('loads onboardings for the page ids only, which is none for an empty page', async () => {
      const { sut, customersRepository, manager } = createSut();
      customersRepository.list.mockResolvedValue({
        items: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      });

      await sut.list({});

      expect(customersRepository.findLatestOnboardings).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        [],
      );
    });
  });

  describe('updateExternalId', () => {
    it('answers 404 for an unknown id and for another organization, writing nothing', async () => {
      const { sut, customersRepository, auditService } = createSut();
      customersRepository.findById.mockResolvedValue(null);

      await expect(sut.updateExternalId(CUSTOMER_ID, 'Y', 'op')).rejects.toBeInstanceOf(
        CustomerNotFoundException,
      );
      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('writes nothing for an unchanged value', async () => {
      const { sut, customersRepository, auditService } = createSut();
      const customer = createCustomer('X');
      customersRepository.findById.mockResolvedValue(customer);

      await expect(sut.updateExternalId(CUSTOMER_ID, 'X', 'op')).resolves.toBe(customer);
      expect(customersRepository.lockExternalId).not.toHaveBeenCalled();
      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(customersRepository.rewriteOpenOnboardingsExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('writes nothing for clearing an ID the customer does not have', async () => {
      const { sut, customersRepository, auditService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer(null));

      await sut.updateExternalId(CUSTOMER_ID, null, 'op');

      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('reads the customer under a write row lock before comparing', async () => {
      const { sut, customersRepository, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));

      await sut.updateExternalId(CUSTOMER_ID, 'Y', 'op');

      expect(customersRepository.findById).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        CUSTOMER_ID,
        'pessimistic_write',
      );
    });

    it('answers 409 for a claimed value and writes nothing', async () => {
      const { sut, customersRepository, auditService, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.isExternalIdClaimed.mockResolvedValue(true);

      await expect(sut.updateExternalId(CUSTOMER_ID, 'Y', 'op')).rejects.toBeInstanceOf(
        CustomerExternalIdTakenException,
      );
      expect(customersRepository.lockExternalId).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        'Y',
      );
      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(customersRepository.rewriteOpenOnboardingsExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('maps the repository unique violation to 409', async () => {
      const { sut, customersRepository, auditService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.updateExternalId.mockRejectedValue(new CustomerExternalIdTakenError());

      await expect(sut.updateExternalId(CUSTOMER_ID, 'Y', 'op')).rejects.toBeInstanceOf(
        CustomerExternalIdTakenException,
      );
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('locks, updates, rewrites open onboardings and audits the rewrite count', async () => {
      const { sut, customersRepository, auditService, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.rewriteOpenOnboardingsExternalId.mockResolvedValue(3);

      const updated = await sut.updateExternalId(CUSTOMER_ID, 'Y', 'operator-oid');

      expect(updated.externalId).toBe('Y');
      expect(customersRepository.lockExternalId).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        'Y',
      );
      expect(customersRepository.rewriteOpenOnboardingsExternalId).toHaveBeenCalledWith(
        manager,
        CUSTOMER_ID,
        'Y',
      );
      expect(auditService.logCustomer).toHaveBeenCalledWith(manager, {
        action: 'customer.external_id_changed',
        actorId: 'operator-oid',
        resourceId: CUSTOMER_ID,
        metadata: { previousExternalId: 'X', externalId: 'Y', onboardingsUpdated: 3 },
      });
    });

    it('clears with null without taking a lock or checking claims', async () => {
      const { sut, customersRepository, auditService, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.rewriteOpenOnboardingsExternalId.mockResolvedValue(1);

      const updated = await sut.updateExternalId(CUSTOMER_ID, null, 'op');

      expect(updated.externalId).toBeNull();
      expect(customersRepository.lockExternalId).not.toHaveBeenCalled();
      expect(customersRepository.isExternalIdClaimed).not.toHaveBeenCalled();
      expect(customersRepository.rewriteOpenOnboardingsExternalId).toHaveBeenCalledWith(
        manager,
        CUSTOMER_ID,
        null,
      );
      expect(auditService.logCustomer).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          metadata: { previousExternalId: 'X', externalId: null, onboardingsUpdated: 1 },
        }),
      );
    });
  });
});
