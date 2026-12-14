import { EntityManager, In, IsNull, Not } from 'typeorm';
import { TERMINAL_WORKFLOW_STATUSES, type WorkflowStatus } from '@tsh/ddl-schema';
import { isUniqueViolation } from '../database/unique-violation';
import { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { paginateQueryBuilder, resolvePaginationWindow, type PaginatedResult } from '../pagination';
import { generateUuidV7 } from '../utils/uuid.util';
import { BusinessEntity } from './entity/business.entity';
import { BusinessExternalIdTakenError } from './errors/business-external-id-taken.error';

export const BUSINESS_EXTERNAL_ID_UNIQUE_INDEX = 'uq_businesses_organization_external_id';

export type BusinessRowLock = 'pessimistic_write' | 'pessimistic_read';

export type CreateBusinessInput = {
  organizationId: string;
  externalId: string | null;
};

export type ListBusinessesFilters = {
  externalId?: string;
  page?: number;
  limit?: number;
};

export type BusinessOnboardingRow = {
  id: string;
  workflowKey: string;
  workflowVersion: number;
  status: WorkflowStatus;
  createdAt: Date;
  completedAt: Date | null;
};

export class BusinessesRepository {
  /**
   * Serialises every claim on one external id of an organization until the transaction ends: a
   * start checking the id and the step creating the business for it take the same lock, so a
   * second start cannot pass the check while a first one has not yet stored the id. The key is
   * hashed in SQL; a collision between two ids only makes their transactions wait for each other.
   */
  async lockExternalId(
    manager: EntityManager,
    organizationId: string,
    externalId: string,
  ): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `business-external-id:${organizationId}:${externalId}`,
    ]);
  }

  /** @throws BusinessExternalIdTakenError when the organization already has that external id. */
  async create(manager: EntityManager, input: CreateBusinessInput): Promise<BusinessEntity> {
    const repository = manager.getRepository(BusinessEntity);
    const business = repository.create({
      id: generateUuidV7(),
      organizationId: input.organizationId,
      externalId: input.externalId,
    });

    try {
      return await repository.save(business);
    } catch (error) {
      if (isUniqueViolation(error, BUSINESS_EXTERNAL_ID_UNIQUE_INDEX)) {
        throw new BusinessExternalIdTakenError();
      }

      throw error;
    }
  }

  /**
   * A null or empty id is no id: TypeORM drops a null `where` value, which would match every
   * business of the organization.
   */
  async findByExternalId(
    manager: EntityManager,
    organizationId: string,
    externalId: string | null,
  ): Promise<BusinessEntity | null> {
    if (externalId === null || externalId === undefined || externalId === '') {
      return null;
    }

    return manager.getRepository(BusinessEntity).findOne({ where: { organizationId, externalId } });
  }

  /**
   * Scoped to the organization: another organization's business is no business here. `lock` takes
   * a row lock until the transaction ends.
   */
  async findById(
    manager: EntityManager,
    organizationId: string,
    id: string,
    lock?: BusinessRowLock,
  ): Promise<BusinessEntity | null> {
    if (id === null || id === undefined || id === '') {
      return null;
    }

    return manager
      .getRepository(BusinessEntity)
      .findOne({ where: { organizationId, id }, ...(lock && { lock: { mode: lock } }) });
  }

  /**
   * Whether the organization's external id is held: by a business, or by an unfinished onboarding
   * without a business, which claims the id when it reaches the create-business step. The caller
   * holds `lockExternalId`.
   */
  async isExternalIdClaimed(
    manager: EntityManager,
    organizationId: string,
    externalId: string,
  ): Promise<boolean> {
    if (
      await manager.getRepository(BusinessEntity).exists({ where: { organizationId, externalId } })
    ) {
      return true;
    }

    return manager.getRepository(OnboardingEntity).exists({
      where: {
        organizationId,
        businessExternalId: externalId,
        businessId: IsNull(),
        status: Not(In([...TERMINAL_WORKFLOW_STATUSES])),
      },
    });
  }

  async list(
    manager: EntityManager,
    organizationId: string,
    filters: ListBusinessesFilters,
  ): Promise<PaginatedResult<BusinessEntity>> {
    const queryBuilder = manager
      .getRepository(BusinessEntity)
      .createQueryBuilder('business')
      .where('business.organizationId = :organizationId', { organizationId })
      .orderBy('business.createdAt', 'DESC')
      .addOrderBy('business.id', 'DESC');

    if (filters.externalId !== undefined) {
      queryBuilder.andWhere('business.externalId = :externalId', {
        externalId: filters.externalId,
      });
    }

    return paginateQueryBuilder(queryBuilder, resolvePaginationWindow(filters));
  }

  /** Every onboarding of the business, newest first. */
  async findOnboardings(
    manager: EntityManager,
    organizationId: string,
    businessId: string,
  ): Promise<BusinessOnboardingRow[]> {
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
      .andWhere('onboarding.businessId = :businessId', { businessId })
      .orderBy('onboarding.createdAt', 'DESC')
      .addOrderBy('onboarding.id', 'DESC')
      .getRawMany<BusinessOnboardingRow>();
  }
}
