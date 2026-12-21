import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { type PaginatedResult } from '../pagination';
import {
  type BusinessOnboardingRow,
  BusinessesRepository,
  type ListBusinessesFilters,
} from './businesses.repository';
import { BusinessEntity } from './entity/business.entity';
import { BusinessNotFoundException } from './errors/business-not-found.exception';

/** Reading businesses, in one organization. */
@Injectable()
export class BusinessesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly businessesRepository: BusinessesRepository,
  ) {}

  /** @throws BusinessNotFoundException for an unknown id and for another organization's. */
  async get(organizationId: string, id: string): Promise<BusinessEntity> {
    const business = await this.businessesRepository.findById(
      this.dataSource.manager,
      organizationId,
      id,
    );

    if (business === null) {
      throw new BusinessNotFoundException();
    }

    return business;
  }

  async list(
    organizationId: string,
    filters: ListBusinessesFilters,
  ): Promise<PaginatedResult<BusinessEntity>> {
    return this.businessesRepository.list(this.dataSource.manager, organizationId, filters);
  }

  /** @throws BusinessNotFoundException for an unknown id and for another organization's. */
  async listOnboardings(organizationId: string, id: string): Promise<BusinessOnboardingRow[]> {
    const manager = this.dataSource.manager;
    const business = await this.businessesRepository.findById(manager, organizationId, id);

    if (business === null) {
      throw new BusinessNotFoundException();
    }

    return this.businessesRepository.findOnboardings(manager, organizationId, id);
  }
}
