import { isUUID } from 'class-validator';
import { EntityManager, In, IsNull, Not } from 'typeorm';
import { TERMINAL_WORKFLOW_STATUSES, type WorkflowStatus } from '@tsh/ddl-schema';
import { escapeLikeValue } from '../database/escape-like-value';
import { isUniqueViolation } from '../database/unique-violation';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { paginateQueryBuilder, resolvePaginationWindow, type PaginatedResult } from '../pagination';
import { generateUuidV7 } from '../utils/uuid.util';
import { CustomerEntity } from './entity/customer.entity';
import { CustomerExternalIdTakenError } from './errors/customer-external-id-taken.error';

export const CUSTOMER_EXTERNAL_ID_UNIQUE_INDEX = 'uq_customers_organization_external_id';

export type CustomerRowLock = 'pessimistic_write' | 'pessimistic_read';

export type CreateCustomerInput = {
  organizationId: string;
  externalId: string | null;
};

export type ListCustomersFilters = {
  externalId?: string;
  search?: string;
  page?: number;
  limit?: number;
};

export type LatestOnboarding = {
  id: string;
  status: WorkflowStatus;
  createdAt: Date;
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

  /**
   * Scoped to the organization: another organization's customer is no customer here. `lock` takes
   * a row lock until the transaction ends: `pessimistic_write` for a change of the row,
   * `pessimistic_read` for a copy of its external id that must not go stale before commit.
   */
  async findById(
    manager: EntityManager,
    organizationId: string,
    id: string,
    lock?: CustomerRowLock,
  ): Promise<CustomerEntity | null> {
    if (id === null || id === undefined || id === '') {
      return null;
    }

    return manager
      .getRepository(CustomerEntity)
      .findOne({ where: { organizationId, id }, ...(lock && { lock: { mode: lock } }) });
  }

  /**
   * Whether the organization's external id is held: by a customer, or by an unfinished onboarding
   * without a customer, which claims the id when it reaches the create-customer step. The caller
   * holds `lockExternalId`.
   */
  async isExternalIdClaimed(
    manager: EntityManager,
    organizationId: string,
    externalId: string,
  ): Promise<boolean> {
    if (
      await manager.getRepository(CustomerEntity).exists({ where: { organizationId, externalId } })
    ) {
      return true;
    }

    return manager.getRepository(OnboardingEntity).exists({
      where: {
        organizationId,
        customerExternalId: externalId,
        customerId: IsNull(),
        status: Not(In([...TERMINAL_WORKFLOW_STATUSES])),
      },
    });
  }

  /** @throws CustomerExternalIdTakenError when the organization already has that external id. */
  async updateExternalId(
    manager: EntityManager,
    customer: CustomerEntity,
    externalId: string | null,
  ): Promise<CustomerEntity> {
    customer.externalId = externalId;

    try {
      return await manager.getRepository(CustomerEntity).save(customer);
    } catch (error) {
      if (isUniqueViolation(error, CUSTOMER_EXTERNAL_ID_UNIQUE_INDEX)) {
        throw new CustomerExternalIdTakenError();
      }

      throw error;
    }
  }

  /** Rewrites the external id on the customer's unfinished onboardings; returns how many. */
  async rewriteOpenOnboardingsExternalId(
    manager: EntityManager,
    customerId: string,
    externalId: string | null,
  ): Promise<number> {
    const result = await manager
      .getRepository(OnboardingEntity)
      .update(
        { customerId, status: Not(In([...TERMINAL_WORKFLOW_STATUSES])) },
        { customerExternalId: externalId },
      );

    return result.affected ?? 0;
  }

  async list(
    manager: EntityManager,
    organizationId: string,
    filters: ListCustomersFilters,
  ): Promise<PaginatedResult<CustomerEntity>> {
    const queryBuilder = manager
      .getRepository(CustomerEntity)
      .createQueryBuilder('customer')
      .where('customer.organizationId = :organizationId', { organizationId })
      .orderBy('customer.createdAt', 'DESC')
      .addOrderBy('customer.id', 'DESC');

    if (filters.externalId !== undefined) {
      queryBuilder.andWhere('customer.externalId = :externalId', {
        externalId: filters.externalId,
      });
    }

    if (filters.search !== undefined) {
      const matchesId = isUUID(filters.search);

      queryBuilder.andWhere(
        `(customer.externalId ILIKE :pattern ESCAPE '\\'${matchesId ? ' OR customer.id = :search' : ''})`,
        {
          pattern: `%${escapeLikeValue(filters.search)}%`,
          ...(matchesId && { search: filters.search }),
        },
      );
    }

    return paginateQueryBuilder(queryBuilder, resolvePaginationWindow(filters));
  }

  /** The newest onboarding of each given customer, whatever its status. */
  async findLatestOnboardings(
    manager: EntityManager,
    organizationId: string,
    customerIds: string[],
  ): Promise<Map<string, LatestOnboarding>> {
    if (customerIds.length === 0) {
      return new Map();
    }

    const rows = await manager
      .getRepository(OnboardingEntity)
      .createQueryBuilder('onboarding')
      .select('onboarding.customerId', 'customerId')
      .addSelect('onboarding.id', 'id')
      .addSelect('onboarding.status', 'status')
      .addSelect('onboarding.createdAt', 'createdAt')
      .distinctOn(['onboarding.customerId'])
      .where('onboarding.organizationId = :organizationId', { organizationId })
      .andWhere('onboarding.customerId IN (:...customerIds)', { customerIds })
      .orderBy('onboarding.customerId')
      .addOrderBy('onboarding.createdAt', 'DESC')
      .addOrderBy('onboarding.id', 'DESC')
      .getRawMany<{ customerId: string } & LatestOnboarding>();

    return new Map(
      rows.map(({ customerId, ...latest }) => [customerId, latest] as [string, LatestOnboarding]),
    );
  }
}
