import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { type PaginatedResult } from '../pagination';
import {
  type BusinessOnboardingRow,
  BusinessesRepository,
  type ListBusinessesFilters,
} from './businesses.repository';
import { BusinessEntity } from './entity/business.entity';
import { BusinessNotFoundException } from './errors/business-not-found.exception';

/** Reading businesses, in the default organization. */
@Injectable()
export class BusinessesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly businessesRepository: BusinessesRepository,
    private readonly organizationsRepository: OrganizationsRepository,
  ) {}

  /** @throws BusinessNotFoundException for an unknown id and for another organization's. */
  async get(id: string): Promise<BusinessEntity> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);
    const business = await this.businessesRepository.findById(manager, organizationId, id);

    if (business === null) {
      throw new BusinessNotFoundException();
    }

    return business;
  }

  async list(filters: ListBusinessesFilters): Promise<PaginatedResult<BusinessEntity>> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);

    return this.businessesRepository.list(manager, organizationId, filters);
  }

  /** @throws BusinessNotFoundException for an unknown id and for another organization's. */
  async listOnboardings(id: string): Promise<BusinessOnboardingRow[]> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);
    const business = await this.businessesRepository.findById(manager, organizationId, id);

    if (business === null) {
      throw new BusinessNotFoundException();
    }

    return this.businessesRepository.findOnboardings(manager, organizationId, id);
  }
}
