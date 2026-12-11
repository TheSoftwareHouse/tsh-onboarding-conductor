import { EntityManager } from 'typeorm';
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
}
