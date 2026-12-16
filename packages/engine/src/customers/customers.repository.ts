import { isUUID } from 'class-validator';
import { EntityManager, In, IsNull, Not } from 'typeorm';
import {
  TERMINAL_WORKFLOW_STATUSES,
  type CustomerEssentials,
  type DocumentExpiry,
  type WorkflowStatus,
} from '@tsh/ddl-schema';
import { escapeLikeValue } from '../database/escape-like-value';
import { isUniqueViolation } from '../database/unique-violation';
import { type AgreementLinkStatus, type AgreementType } from '../agreements/agreement.types';
import { OnboardingAgreementEntity } from '../onboardings/entity/onboarding-agreement.entity';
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

export type CustomerOnboardingRow = {
  id: string;
  workflowKey: string;
  workflowVersion: number;
  status: WorkflowStatus;
  createdAt: Date;
  completedAt: Date | null;
};

export type CustomerAcceptedAgreementRow = {
  key: string;
  type: AgreementType;
  version: number;
  acceptedAt: Date;
  onboardingId: string;
};

const ACCEPTED_LINK_STATUS: AgreementLinkStatus = 'accepted';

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

  /**
   * Serializes identity-verification submits of one customer for the rest of the transaction, so
   * two onboardings cannot both open a provider applicant for the same customer. The key is hashed
   * in SQL; a collision between two ids only makes their transactions wait for each other.
   */
  async lockCustomerVerification(manager: EntityManager, customerId: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `customer-verification:${customerId}`,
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

  /** Every onboarding of the customer, newest first. */
  async findOnboardings(
    manager: EntityManager,
    organizationId: string,
    customerId: string,
  ): Promise<CustomerOnboardingRow[]> {
    return manager
      .getRepository(OnboardingEntity)
      .createQueryBuilder('onboarding')
      .innerJoin('onboarding.workflowVersion', 'version')
      .innerJoin('version.workflow', 'workflow')
      .select('onboarding.id', 'id')
      .addSelect('workflow.key', 'workflowKey')
      .addSelect('version.version', 'workflowVersion')
      .addSelect('onboarding.status', 'status')
      .addSelect('onboarding.createdAt', 'createdAt')
      .addSelect('onboarding.completedAt', 'completedAt')
      .where('onboarding.organizationId = :organizationId', { organizationId })
      .andWhere('onboarding.customerId = :customerId', { customerId })
      .orderBy('onboarding.createdAt', 'DESC')
      .addOrderBy('onboarding.id', 'DESC')
      .getRawMany<CustomerOnboardingRow>();
  }

  /**
   * One row per accepted link of the customer's onboardings, each with the version it was accepted
   * at and its own `accepted_at`, newest first.
   */
  async findAcceptedAgreements(
    manager: EntityManager,
    organizationId: string,
    customerId: string,
  ): Promise<CustomerAcceptedAgreementRow[]> {
    return manager
      .getRepository(OnboardingAgreementEntity)
      .createQueryBuilder('link')
      .innerJoin('link.onboarding', 'onboarding')
      .innerJoin('link.agreementVersion', 'version')
      .innerJoin('version.agreement', 'agreement')
      .select('agreement.key', 'key')
      .addSelect('agreement.type', 'type')
      .addSelect('version.version', 'version')
      .addSelect('link.acceptedAt', 'acceptedAt')
      .addSelect('link.onboardingId', 'onboardingId')
      .where('onboarding.organizationId = :organizationId', { organizationId })
      .andWhere('onboarding.customerId = :customerId', { customerId })
      .andWhere('link.status = :status', { status: ACCEPTED_LINK_STATUS })
      .orderBy('link.acceptedAt', 'DESC')
      .addOrderBy('link.onboardingId', 'DESC')
      .addOrderBy('version.version', 'DESC')
      .getRawMany<CustomerAcceptedAgreementRow>();
  }

  /**
   * What a workflow condition and a connector step may read about the customer: the document
   * expiry and the keys of the agreements accepted on any of the customer's onboardings.
   */
  async findEssentials(manager: EntityManager, customerId: string): Promise<CustomerEssentials> {
    const customer = await manager.getRepository(CustomerEntity).findOne({
      where: { id: customerId },
    });
    const rows = await manager
      .getRepository(OnboardingAgreementEntity)
      .createQueryBuilder('link')
      .innerJoin('link.onboarding', 'onboarding')
      .innerJoin('link.agreementVersion', 'version')
      .innerJoin('version.agreement', 'agreement')
      .select('agreement.key', 'key')
      .distinct(true)
      .where('onboarding.customerId = :customerId', { customerId })
      .andWhere('link.status = :status', { status: ACCEPTED_LINK_STATUS })
      .orderBy('agreement.key', 'ASC')
      .getRawMany<{ key: string }>();

    return {
      documentExpiry: customer?.documentExpiry ?? null,
      acceptedAgreementKeys: rows.map((row) => row.key),
    };
  }

  /** Overwrites the customer's document expiry; the caller holds the customer's lock. */
  async setDocumentExpiry(
    manager: EntityManager,
    customerId: string,
    documentExpiry: DocumentExpiry,
  ): Promise<void> {
    await manager.getRepository(CustomerEntity).update({ id: customerId }, { documentExpiry });
  }

  /**
   * Overwrites the data kept for the customer. An `update`, never a `save`, so the customer's
   * other encrypted columns are not rewritten; the caller holds the row lock it read under.
   */
  async setKeptData(
    manager: EntityManager,
    customerId: string,
    keptData: Record<string, unknown>,
    keptDataUpdatedAt: Date,
  ): Promise<void> {
    await manager
      .getRepository(CustomerEntity)
      .update({ id: customerId }, { keptData, keptDataUpdatedAt });
  }

  /** The customer's onboardings with `context` hydrated (and decrypted) and the workflow loaded. */
  async findOnboardingsWithContext(
    manager: EntityManager,
    organizationId: string,
    customerId: string,
  ): Promise<OnboardingEntity[]> {
    return manager.getRepository(OnboardingEntity).find({
      where: { organizationId, customerId },
      relations: { workflowVersion: { workflow: true } },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }
}
