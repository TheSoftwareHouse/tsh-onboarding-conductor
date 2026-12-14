import { EntityManager } from 'typeorm';
import { CustomerDataDeliveriesRepository } from './customer-data-deliveries.repository';
import { CustomerDataDeliveryEntity } from './entity/customer-data-delivery.entity';

describe('CustomerDataDeliveriesRepository', () => {
  const delivery = {
    onboardingId: 'onboarding-1',
    customerId: 'customer-1',
    organizationId: 'org-1',
    stepName: 'send',
    connectorId: 'http_customer_data',
    connectorName: 'CRM',
    deliveredAt: new Date('2026-12-09T10:00:00.000Z'),
    localRecord: 'essentials' as const,
  };

  const createHarness = () => {
    const repository = {
      create: jest.fn((entity: Partial<CustomerDataDeliveryEntity>) => entity),
      save: jest.fn(async (entity: unknown) => entity),
      exists: jest.fn().mockResolvedValue(true),
    };
    const getRepository = jest.fn().mockReturnValue(repository);
    const manager = { getRepository } as unknown as EntityManager;

    return { sut: new CustomerDataDeliveriesRepository(), manager, getRepository, repository };
  };

  describe('create', () => {
    it('saves the delivery with a new id through the given manager', async () => {
      const { sut, manager, getRepository, repository } = createHarness();

      const saved = await sut.create(manager, delivery);

      expect(getRepository).toHaveBeenCalledWith(CustomerDataDeliveryEntity);
      expect(saved).toMatchObject(delivery);
      expect(saved.id).toEqual(expect.any(String));
      expect(repository.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('hasEssentialsDelivery', () => {
    it('asks the given manager for an essentials row of the onboarding', async () => {
      const { sut, manager, getRepository, repository } = createHarness();

      await expect(sut.hasEssentialsDelivery(manager, 'onboarding-1')).resolves.toBe(true);

      expect(getRepository).toHaveBeenCalledWith(CustomerDataDeliveryEntity);
      expect(repository.exists).toHaveBeenCalledWith({
        where: { onboardingId: 'onboarding-1', localRecord: 'essentials' },
      });
    });

    it('reports false when there is none', async () => {
      const { sut, manager, repository } = createHarness();
      repository.exists.mockResolvedValue(false);

      await expect(sut.hasEssentialsDelivery(manager, 'onboarding-1')).resolves.toBe(false);
    });
  });
});
