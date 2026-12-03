import { EntityManager } from 'typeorm';
import { isUniqueViolation } from '../database/unique-violation';
import { generateUuidV7 } from '../utils/uuid.util';
import { CustomerEntity } from './entity/customer.entity';
import { CustomerExternalIdTakenError } from './errors/customer-external-id-taken.error';

export const CUSTOMER_EXTERNAL_ID_UNIQUE_INDEX = 'uq_customers_organization_external_id';

export type CreateCustomerInput = {
  organizationId: string;
  externalId: string | null;
};

export class CustomersRepository {
  /**
   * Serialises every claim on one external id of an organization until the transaction ends: a
   * start checking the id and the step creating the customer for it take the same lock, so a
   * second start cannot pass the check while a first one has not yet stored the id. The key is
   * hashed in SQL; a collision between two ids only makes their transactions wait for each other.
   */
  async lockExternalId(
    manager: EntityManager,
    organizationId: string,
    externalId: string,
  ): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `customer-external-id:${organizationId}:${externalId}`,
    ]);
  }

  /** @throws CustomerExternalIdTakenError when the organization already has that external id. */
  async create(manager: EntityManager, input: CreateCustomerInput): Promise<CustomerEntity> {
    const repository = manager.getRepository(CustomerEntity);
    const customer = repository.create({
      id: generateUuidV7(),
      organizationId: input.organizationId,
      externalId: input.externalId,
    });

    try {
      return await repository.save(customer);
    } catch (error) {
      if (isUniqueViolation(error, CUSTOMER_EXTERNAL_ID_UNIQUE_INDEX)) {
        throw new CustomerExternalIdTakenError();
      }

      throw error;
    }
  }

  /**
   * A null or empty id is no id: TypeORM drops a null `where` value, which would match every
   * customer of the organization.
   */
  async findByExternalId(
    manager: EntityManager,
    organizationId: string,
    externalId: string | null,
  ): Promise<CustomerEntity | null> {
    if (externalId === null || externalId === undefined || externalId === '') {
      return null;
    }

    return manager.getRepository(CustomerEntity).findOne({ where: { organizationId, externalId } });
  }

  /** Scoped to the organization: another organization's customer is no customer here. */
  async findById(
    manager: EntityManager,
    organizationId: string,
    id: string,
  ): Promise<CustomerEntity | null> {
    if (id === null || id === undefined || id === '') {
      return null;
    }

    return manager.getRepository(CustomerEntity).findOne({ where: { organizationId, id } });
  }
}
