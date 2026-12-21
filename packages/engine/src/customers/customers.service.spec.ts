import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { CustomerExternalIdTakenException } from '../onboardings/errors/customer-external-id-taken.exception';
import { CustomerNotFoundException } from '../onboardings/errors/customer-not-found.exception';
import type { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { WorkflowNotFoundException } from '../workflows/errors/workflow-not-found.exception';
import { WorkflowRegistryService } from '../workflows/workflow-registry.service';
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
    keptData: null,
    keptDataUpdatedAt: null,
  } as unknown as CustomerEntity;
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
    findOnboardings: jest.fn().mockResolvedValue([]),
    findAcceptedAgreements: jest.fn().mockResolvedValue([]),
    findOnboardingsWithContext: jest.fn().mockResolvedValue([]),
    findLatestOnboardings: jest.fn().mockResolvedValue(new Map()),
    lockExternalId: jest.fn(),
    isExternalIdClaimed: jest.fn().mockResolvedValue(false),
    updateExternalId: jest.fn((_m: EntityManager, customer: CustomerEntity, id: string | null) =>
      Promise.resolve({ ...customer, externalId: id }),
    ),
    rewriteOpenOnboardingsExternalId: jest.fn().mockResolvedValue(0),
  } as unknown as jest.Mocked<CustomersRepository>;
  const auditService = {
    logCustomer: jest.fn(),
    logCustomerDataRead: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<AuditService>;
  const workflowRegistryService = {
    getDefinitionByVersionId: jest.fn(),
  } as unknown as jest.Mocked<WorkflowRegistryService>;

  return {
    manager,
    customersRepository,
    auditService,
    workflowRegistryService,
    sut: new CustomersService(
      dataSource,
      customersRepository,
      auditService,
      workflowRegistryService,
    ),
  };
}

describe('CustomersService', () => {
  describe('get', () => {
    it('returns the customer of the organization', async () => {
      const { sut, customersRepository, manager } = createSut();
      const customer = createCustomer('X');
      customersRepository.findById.mockResolvedValue(customer);

      await expect(sut.get(ORGANIZATION_ID, CUSTOMER_ID)).resolves.toBe(customer);
      expect(customersRepository.findById).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        CUSTOMER_ID,
      );
    });

    it('answers 404 for an unknown id and for another organization, which look the same', async () => {
      const { sut, customersRepository } = createSut();
      customersRepository.findById.mockResolvedValue(null);

      await expect(sut.get(ORGANIZATION_ID, CUSTOMER_ID)).rejects.toBeInstanceOf(
        CustomerNotFoundException,
      );
    });
  });

  describe('list', () => {
    it('lists the default organization with the filters given', async () => {
      const { sut, customersRepository, manager } = createSut();
      const page = { items: [], total: 0, page: 1, limit: 20, totalPages: 0 };
      customersRepository.list.mockResolvedValue(page);

      await expect(sut.list(ORGANIZATION_ID, { externalId: 'X', page: 1 })).resolves.toEqual(page);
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

      const result = await sut.list(ORGANIZATION_ID, {});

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

      await sut.list(ORGANIZATION_ID, {});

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

      await expect(
        sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, 'Y', 'op'),
      ).rejects.toBeInstanceOf(CustomerNotFoundException);
      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('writes nothing for an unchanged value', async () => {
      const { sut, customersRepository, auditService } = createSut();
      const customer = createCustomer('X');
      customersRepository.findById.mockResolvedValue(customer);

      await expect(sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, 'X', 'op')).resolves.toBe(
        customer,
      );
      expect(customersRepository.lockExternalId).not.toHaveBeenCalled();
      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(customersRepository.rewriteOpenOnboardingsExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('writes nothing for clearing an ID the customer does not have', async () => {
      const { sut, customersRepository, auditService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer(null));

      await sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, null, 'op');

      expect(customersRepository.updateExternalId).not.toHaveBeenCalled();
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('reads the customer under a write row lock before comparing', async () => {
      const { sut, customersRepository, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));

      await sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, 'Y', 'op');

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

      await expect(
        sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, 'Y', 'op'),
      ).rejects.toBeInstanceOf(CustomerExternalIdTakenException);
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

      await expect(
        sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, 'Y', 'op'),
      ).rejects.toBeInstanceOf(CustomerExternalIdTakenException);
      expect(auditService.logCustomer).not.toHaveBeenCalled();
    });

    it('locks, updates, rewrites open onboardings and audits the rewrite count', async () => {
      const { sut, customersRepository, auditService, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.rewriteOpenOnboardingsExternalId.mockResolvedValue(3);

      const updated = await sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, 'Y', 'operator-oid');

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

      const updated = await sut.updateExternalId(ORGANIZATION_ID, CUSTOMER_ID, null, 'op');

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

  describe('listOnboardings and listAgreements', () => {
    it('read the customer rows of the organization', async () => {
      const { sut, customersRepository, manager } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      const onboardings = [{ id: 'o-1' }];
      const agreements = [{ key: 'terms' }];
      customersRepository.findOnboardings.mockResolvedValue(onboardings as never);
      customersRepository.findAcceptedAgreements.mockResolvedValue(agreements as never);

      await expect(sut.listOnboardings(ORGANIZATION_ID, CUSTOMER_ID)).resolves.toBe(onboardings);
      await expect(sut.listAgreements(ORGANIZATION_ID, CUSTOMER_ID)).resolves.toBe(agreements);
      expect(customersRepository.findOnboardings).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        CUSTOMER_ID,
      );
      expect(customersRepository.findAcceptedAgreements).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        CUSTOMER_ID,
      );
    });

    it('answer 404 for an unknown customer without reading its rows', async () => {
      const { sut, customersRepository } = createSut();
      customersRepository.findById.mockResolvedValue(null);

      await expect(sut.listOnboardings(ORGANIZATION_ID, CUSTOMER_ID)).rejects.toBeInstanceOf(
        CustomerNotFoundException,
      );
      await expect(sut.listAgreements(ORGANIZATION_ID, CUSTOMER_ID)).rejects.toBeInstanceOf(
        CustomerNotFoundException,
      );
      expect(customersRepository.findOnboardings).not.toHaveBeenCalled();
      expect(customersRepository.findAcceptedAgreements).not.toHaveBeenCalled();
    });
  });

  describe('readData', () => {
    const definition = (...fields: [string, boolean?][]) =>
      ({
        steps: [
          {
            data: Object.fromEntries(
              fields.map(([key, persist]) => [key, persist === undefined ? {} : { persist }]),
            ),
          },
        ],
      }) as never;

    function createOnboarding(
      id: string,
      context: Record<string, unknown>,
      workflowKey = 'kyc',
      localRecordDroppedAt: Date | null = null,
    ): OnboardingEntity {
      return {
        id,
        context,
        workflowVersionId: `version-${id}`,
        createdAt: new Date('2026-12-02T10:00:00.000Z'),
        localRecordDroppedAt,
        getWorkflowKey: () => workflowKey,
        getWorkflowVersionNumber: () => 1,
      } as unknown as OnboardingEntity;
    }

    it('answers 404 for an unknown customer, with no audit row', async () => {
      const { sut, customersRepository, auditService } = createSut();
      customersRepository.findById.mockResolvedValue(null);

      await expect(sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1')).rejects.toBeInstanceOf(
        CustomerNotFoundException,
      );
      expect(customersRepository.findOnboardingsWithContext).not.toHaveBeenCalled();
      expect(auditService.logCustomerDataRead).not.toHaveBeenCalled();
    });

    it('audits the onboarding ids and no value, on the transaction manager', async () => {
      const { sut, customersRepository, auditService, workflowRegistryService, manager } =
        createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.findOnboardingsWithContext.mockResolvedValue([
        createOnboarding('o-1', { email: 'secret@example.com' }),
        createOnboarding('o-2', { stray: 'hidden' }),
      ]);
      workflowRegistryService.getDefinitionByVersionId.mockResolvedValue(definition(['email']));

      await sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1');

      expect(auditService.logCustomerDataRead).toHaveBeenCalledTimes(1);
      expect(auditService.logCustomerDataRead).toHaveBeenCalledWith(manager, {
        actorId: 'op-1',
        customerId: CUSTOMER_ID,
        onboardingIds: ['o-1', 'o-2'],
      });
      expect(JSON.stringify(auditService.logCustomerDataRead.mock.calls)).not.toContain(
        'secret@example.com',
      );
      expect(workflowRegistryService.getDefinitionByVersionId).toHaveBeenCalledWith(
        'version-o-1',
        manager,
      );
    });

    it('writes the audit row before it projects, and returns no data when the write fails', async () => {
      const { sut, customersRepository, auditService, workflowRegistryService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.findOnboardingsWithContext.mockResolvedValue([
        createOnboarding('o-1', { email: 'a' }),
      ]);
      auditService.logCustomerDataRead.mockRejectedValue(new Error('audit down'));

      await expect(sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1')).rejects.toThrow(
        'audit down',
      );
      expect(workflowRegistryService.getDefinitionByVersionId).not.toHaveBeenCalled();
    });

    it('projects kept data in stored order with labels and the update time', async () => {
      const { sut, customersRepository } = createSut();
      customersRepository.findById.mockResolvedValue({
        ...createCustomer('X'),
        keptData: { documentExpiry: '2030-01-01', fullName: 'Ada' },
        keptDataUpdatedAt: new Date('2026-12-03T10:00:00.000Z'),
      } as CustomerEntity);

      const result = await sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1');

      expect(result.keptData).toEqual({
        fields: [
          { key: 'documentExpiry', label: 'Document expiry', value: '2030-01-01' },
          { key: 'fullName', label: 'Full name', value: 'Ada' },
        ],
        updatedAt: '2026-12-03T10:00:00.000Z',
      });
    });

    it('writes the audit row for a customer with no onboardings', async () => {
      const { sut, customersRepository, auditService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));

      await expect(sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1')).resolves.toEqual({
        customerId: CUSTOMER_ID,
        keptData: null,
        onboardings: [],
      });
      expect(auditService.logCustomerDataRead).toHaveBeenCalledWith(expect.anything(), {
        actorId: 'op-1',
        customerId: CUSTOMER_ID,
        onboardingIds: [],
      });
    });

    it('lists declared fields in step order, labelled, and undeclared keys as other data', async () => {
      const { sut, customersRepository, workflowRegistryService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.findOnboardingsWithContext.mockResolvedValue([
        createOnboarding('o-1', { lastName: 'Doe', firstName: { a: 1 }, stray: 5 }),
      ]);
      workflowRegistryService.getDefinitionByVersionId.mockResolvedValue(
        definition(['firstName'], ['lastName'], ['missing'], ['skipped', false]),
      );

      const result = await sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1');

      expect(result.onboardings).toEqual([
        {
          onboardingId: 'o-1',
          workflowKey: 'kyc',
          workflowVersion: 1,
          createdAt: '2026-12-02T10:00:00.000Z',
          fields: [
            { key: 'firstName', label: 'First name', value: { a: 1 } },
            { key: 'lastName', label: 'Last name', value: 'Doe' },
          ],
          otherData: { stray: 5 },
          localRecordDroppedAt: null,
        },
      ]);
    });

    it('returns no data and the drop timestamp for an onboarding whose local record was dropped', async () => {
      const { sut, customersRepository, workflowRegistryService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.findOnboardingsWithContext.mockResolvedValue([
        createOnboarding('o-1', {}, 'kyc', new Date('2026-12-03T09:00:00.000Z')),
      ]);
      workflowRegistryService.getDefinitionByVersionId.mockResolvedValue(definition(['firstName']));

      const result = await sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1');

      expect(result.onboardings[0]).toMatchObject({
        fields: [],
        otherData: null,
        localRecordDroppedAt: '2026-12-03T09:00:00.000Z',
      });
    });

    it('puts the whole context in other data when the definition is unknown', async () => {
      const { sut, customersRepository, workflowRegistryService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.findOnboardingsWithContext.mockResolvedValue([
        createOnboarding('o-1', { email: 'a' }, 'retired'),
      ]);
      workflowRegistryService.getDefinitionByVersionId.mockRejectedValue(
        new WorkflowNotFoundException(),
      );

      const result = await sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1');

      expect(result.onboardings[0].fields).toEqual([]);
      expect(result.onboardings[0].otherData).toEqual({ email: 'a' });
    });

    it('lets any other definition failure fail the read', async () => {
      const { sut, customersRepository, workflowRegistryService } = createSut();
      customersRepository.findById.mockResolvedValue(createCustomer('X'));
      customersRepository.findOnboardingsWithContext.mockResolvedValue([
        createOnboarding('o-1', { email: 'a' }),
      ]);
      workflowRegistryService.getDefinitionByVersionId.mockRejectedValue(new Error('boom'));

      await expect(sut.readData(ORGANIZATION_ID, CUSTOMER_ID, 'op-1')).rejects.toThrow('boom');
    });
  });
});
