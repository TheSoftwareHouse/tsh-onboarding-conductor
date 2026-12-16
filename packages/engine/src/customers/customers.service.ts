import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import type { NormalizedWorkflowDefinition } from '@tsh/ddl-schema';
import { AuditService } from '../audit/audit.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { CustomerExternalIdTakenException } from '../onboardings/errors/customer-external-id-taken.exception';
import { CustomerNotFoundException } from '../onboardings/errors/customer-not-found.exception';
import { humanizeKey, listPersistedDataFields } from '../onboardings/domain/collected-data-fields';
import type { OnboardingEntity } from '../onboardings/entity/onboarding.entity';
import { type PaginatedResult } from '../pagination';
import { isWorkflowDefinitionUnavailable } from '../workflows/errors/is-workflow-definition-unavailable';
import { WorkflowRegistryService } from '../workflows/workflow-registry.service';
import {
  type CustomerAcceptedAgreementRow,
  type CustomerOnboardingRow,
  CustomersRepository,
  type LatestOnboarding,
  type ListCustomersFilters,
} from './customers.repository';
import { CustomerEntity } from './entity/customer.entity';
import type { CustomerDataResponseDto } from './dto/customer-data.response.dto';
import { CustomerExternalIdTakenError } from './errors/customer-external-id-taken.error';

/** A customer of a list page, with its newest onboarding when it has one. */
export type CustomerListItem = {
  customer: CustomerEntity;
  latestOnboarding: LatestOnboarding | undefined;
};

/** Reading customers and changing their external ID, in the default organization. */
@Injectable()
export class CustomersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly customersRepository: CustomersRepository,
    private readonly organizationsRepository: OrganizationsRepository,
    private readonly auditService: AuditService,
    private readonly workflowRegistryService: WorkflowRegistryService,
  ) {}

  /** @throws CustomerNotFoundException for an unknown id and for another organization's. */
  async get(id: string): Promise<CustomerEntity> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);
    const customer = await this.customersRepository.findById(manager, organizationId, id);

    if (customer === null) {
      throw new CustomerNotFoundException();
    }

    return customer;
  }

  /** @throws CustomerNotFoundException for an unknown id and for another organization's. */
  async listOnboardings(id: string): Promise<CustomerOnboardingRow[]> {
    const manager = this.dataSource.manager;
    const { organizationId } = await this.requireCustomer(manager, id);

    return this.customersRepository.findOnboardings(manager, organizationId, id);
  }

  /** @throws CustomerNotFoundException for an unknown id and for another organization's. */
  async listAgreements(id: string): Promise<CustomerAcceptedAgreementRow[]> {
    const manager = this.dataSource.manager;
    const { organizationId } = await this.requireCustomer(manager, id);

    return this.customersRepository.findAcceptedAgreements(manager, organizationId, id);
  }

  /**
   * The data collected about a customer, per onboarding. The read is audited first, in the same
   * transaction and before anything is projected: when the audit row cannot be written, no data is
   * returned. The audit metadata holds the onboarding ids, never a value.
   *
   * @throws CustomerNotFoundException for an unknown id and for another organization's.
   */
  async readData(id: string, actorId: string): Promise<CustomerDataResponseDto> {
    return this.dataSource.transaction(async (manager) => {
      const customer = await this.requireCustomer(manager, id);
      const organizationId = customer.organizationId;
      const onboardings = await this.customersRepository.findOnboardingsWithContext(
        manager,
        organizationId,
        id,
      );

      await this.auditService.logCustomerDataRead(manager, {
        actorId,
        customerId: id,
        onboardingIds: onboardings.map((onboarding) => onboarding.id),
      });

      const definitions = new Map<string, NormalizedWorkflowDefinition | null>();
      const projected: CustomerDataResponseDto['onboardings'] = [];

      for (const onboarding of onboardings) {
        projected.push(
          this.projectOnboardingData(
            onboarding,
            await this.resolveDefinition(onboarding, definitions),
          ),
        );
      }

      return { customerId: id, keptData: this.projectKeptData(customer), onboardings: projected };
    });
  }

  /** @returns the customer, once it is known to belong to the default organization. */
  private async requireCustomer(
    manager: EntityManager,
    customerId: string,
  ): Promise<CustomerEntity> {
    const organizationId = await this.organizationsRepository.getDefaultId(manager);
    const customer = await this.customersRepository.findById(manager, organizationId, customerId);

    if (customer === null) {
      throw new CustomerNotFoundException();
    }

    return customer;
  }

  /** The fields the Conductor keeps on the customer, in stored order; `null` while none is kept. */
  private projectKeptData(customer: CustomerEntity): CustomerDataResponseDto['keptData'] {
    if (customer.keptData === null || customer.keptDataUpdatedAt === null) {
      return null;
    }

    return {
      fields: Object.entries(customer.keptData).map(([key, value]) => ({
        key,
        label: humanizeKey(key),
        value,
      })),
      updatedAt: customer.keptDataUpdatedAt.toISOString(),
    };
  }

  /** `null` when the definition is outside the active scopes, as the CSV export treats it. */
  private async resolveDefinition(
    onboarding: OnboardingEntity,
    cache: Map<string, NormalizedWorkflowDefinition | null>,
  ): Promise<NormalizedWorkflowDefinition | null> {
    const workflowKey = onboarding.getWorkflowKey();
    const version = onboarding.getWorkflowVersionNumber();
    const cacheKey = `${workflowKey}@${version}`;

    if (cache.has(cacheKey)) {
      return cache.get(cacheKey) ?? null;
    }

    try {
      const definition = await this.workflowRegistryService.getDefinitionForAdmin(
        workflowKey,
        version,
      );

      cache.set(cacheKey, definition);

      return definition;
    } catch (error: unknown) {
      if (!isWorkflowDefinitionUnavailable(error)) {
        throw error;
      }

      cache.set(cacheKey, null);

      return null;
    }
  }

  private projectOnboardingData(
    onboarding: OnboardingEntity,
    definition: NormalizedWorkflowDefinition | null,
  ): CustomerDataResponseDto['onboardings'][number] {
    const context = onboarding.context;
    const declared = definition === null ? [] : listPersistedDataFields(definition);
    const declaredKeys = new Set(declared);
    const other = Object.entries(context).filter(([key]) => !declaredKeys.has(key));

    return {
      onboardingId: onboarding.id,
      workflowKey: onboarding.getWorkflowKey(),
      workflowVersion: onboarding.getWorkflowVersionNumber(),
      createdAt: onboarding.createdAt.toISOString(),
      fields: declared
        .filter((key) => key in context)
        .map((key) => ({ key, label: humanizeKey(key), value: context[key] })),
      otherData: other.length === 0 ? null : Object.fromEntries(other),
      localRecordDroppedAt: onboarding.localRecordDroppedAt?.toISOString() ?? null,
    };
  }

  async list(filters: ListCustomersFilters): Promise<PaginatedResult<CustomerListItem>> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);
    const page = await this.customersRepository.list(manager, organizationId, filters);
    const latestOnboardings = await this.customersRepository.findLatestOnboardings(
      manager,
      organizationId,
      page.items.map((customer) => customer.id),
    );

    return {
      ...page,
      items: page.items.map((customer) => ({
        customer,
        latestOnboarding: latestOnboardings.get(customer.id),
      })),
    };
  }

  /**
   * Sets, changes or clears a customer's external ID. One transaction covers the customer row,
   * the rewrite of its unfinished onboardings' copies and the audit row. Finished onboardings keep
   * the value they ran with.
   *
   * @throws CustomerNotFoundException for an unknown id and for another organization's.
   * @throws CustomerExternalIdTakenException when the organization already holds the value.
   */
  async updateExternalId(
    id: string,
    externalId: string | null,
    operator: string,
  ): Promise<CustomerEntity> {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const organizationId = await this.organizationsRepository.getDefaultId(manager);
        // Row lock: a start linking this customer waits, and a second change reads the committed
        // value, so neither copies or records a stale external id.
        const customer = await this.customersRepository.findById(
          manager,
          organizationId,
          id,
          'pessimistic_write',
        );

        if (customer === null) {
          throw new CustomerNotFoundException();
        }

        if (customer.externalId === externalId) {
          return customer;
        }

        const previousExternalId = customer.externalId;

        if (externalId !== null) {
          // The lock start takes, so a start and this change cannot both pass the check.
          await this.customersRepository.lockExternalId(manager, organizationId, externalId);

          if (
            await this.customersRepository.isExternalIdClaimed(manager, organizationId, externalId)
          ) {
            throw new CustomerExternalIdTakenException();
          }
        }

        const updated = await this.customersRepository.updateExternalId(
          manager,
          customer,
          externalId,
        );
        const onboardingsUpdated = await this.customersRepository.rewriteOpenOnboardingsExternalId(
          manager,
          customer.id,
          externalId,
        );

        await this.auditService.logCustomer(manager, {
          action: 'customer.external_id_changed',
          actorId: operator,
          resourceId: customer.id,
          metadata: { previousExternalId, externalId, onboardingsUpdated },
        });

        return updated;
      });
    } catch (error) {
      if (error instanceof CustomerExternalIdTakenError) {
        throw new CustomerExternalIdTakenException();
      }

      throw error;
    }
  }
}
