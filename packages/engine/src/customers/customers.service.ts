import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { CustomerExternalIdTakenException } from '../onboardings/errors/customer-external-id-taken.exception';
import { CustomerNotFoundException } from '../onboardings/errors/customer-not-found.exception';
import { type PaginatedResult } from '../pagination';
import {
  CustomersRepository,
  type LatestOnboarding,
  type ListCustomersFilters,
} from './customers.repository';
import { CustomerEntity } from './entity/customer.entity';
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
