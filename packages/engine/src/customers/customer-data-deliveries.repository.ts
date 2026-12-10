import { EntityManager } from 'typeorm';
import type { LocalRecord } from '../organization-settings/domain/local-record';
import { generateUuidV7 } from '../utils/uuid.util';
import { CustomerDataDeliveryEntity } from './entity/customer-data-delivery.entity';

export type CreateCustomerDataDeliveryInput = {
  onboardingId: string;
  customerId: string;
  organizationId: string;
  stepName: string;
  connectorId: string;
  connectorName: string;
  deliveredAt: Date;
  localRecord: LocalRecord;
};

export class CustomerDataDeliveriesRepository {
  /** Records one acknowledged delivery with the caller's manager, so it commits with the step. */
  async create(
    manager: EntityManager,
    delivery: CreateCustomerDataDeliveryInput,
  ): Promise<CustomerDataDeliveryEntity> {
    const repository = manager.getRepository(CustomerDataDeliveryEntity);

    return repository.save(repository.create({ id: generateUuidV7(), ...delivery }));
  }

  /** Whether the onboarding holds a delivery that kept only the essentials, rows of this transaction included. */
  async hasEssentialsDelivery(manager: EntityManager, onboardingId: string): Promise<boolean> {
    return manager
      .getRepository(CustomerDataDeliveryEntity)
      .exists({ where: { onboardingId, localRecord: 'essentials' } });
  }
}
