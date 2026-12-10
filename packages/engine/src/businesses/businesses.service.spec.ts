import { DataSource, EntityManager } from 'typeorm';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { BusinessesRepository } from './businesses.repository';
import { BusinessesService } from './businesses.service';
import { BusinessEntity } from './entity/business.entity';
import { BusinessNotFoundException } from './errors/business-not-found.exception';

const ORGANIZATION_ID = 'org-1';
const BUSINESS_ID = '01912345-6789-7abc-8def-0123456789b1';

function createBusiness(): BusinessEntity {
  return {
    id: BUSINESS_ID,
    organizationId: ORGANIZATION_ID,
    externalId: 'X',
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
  } as BusinessEntity;
}

function createSut() {
  const manager = {} as EntityManager;
  const dataSource = { manager } as unknown as DataSource;
  const businessesRepository = {
    findById: jest.fn(),
    list: jest.fn(),
    findOnboardings: jest.fn().mockResolvedValue([]),
  } as unknown as jest.Mocked<BusinessesRepository>;
  const organizationsRepository = {
    getDefaultId: jest.fn().mockResolvedValue(ORGANIZATION_ID),
  } as unknown as jest.Mocked<OrganizationsRepository>;

  return {
    manager,
    businessesRepository,
    sut: new BusinessesService(dataSource, businessesRepository, organizationsRepository),
  };
}

describe('BusinessesService', () => {
  describe('get', () => {
    it('returns the business of the organization', async () => {
      const { sut, businessesRepository, manager } = createSut();
      const business = createBusiness();
      businessesRepository.findById.mockResolvedValue(business);

      await expect(sut.get(BUSINESS_ID)).resolves.toBe(business);
      expect(businessesRepository.findById).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        BUSINESS_ID,
      );
    });

    it('throws BusinessNotFoundException for an unknown or foreign id', async () => {
      const { sut, businessesRepository } = createSut();
      businessesRepository.findById.mockResolvedValue(null);

      await expect(sut.get(BUSINESS_ID)).rejects.toBeInstanceOf(BusinessNotFoundException);
    });
  });

  describe('list', () => {
    it('lists the organization page with the filters', async () => {
      const { sut, businessesRepository, manager } = createSut();
      const page = { items: [createBusiness()], total: 1, page: 1, limit: 20 };
      businessesRepository.list.mockResolvedValue(page as never);

      await expect(sut.list({ externalId: 'X' })).resolves.toBe(page);
      expect(businessesRepository.list).toHaveBeenCalledWith(manager, ORGANIZATION_ID, {
        externalId: 'X',
      });
    });
  });

  describe('listOnboardings', () => {
    it('returns the onboardings of a business of the organization', async () => {
      const { sut, businessesRepository, manager } = createSut();
      const rows = [{ id: 'o-1' }];
      businessesRepository.findById.mockResolvedValue(createBusiness());
      businessesRepository.findOnboardings.mockResolvedValue(rows as never);

      await expect(sut.listOnboardings(BUSINESS_ID)).resolves.toBe(rows);
      expect(businessesRepository.findOnboardings).toHaveBeenCalledWith(
        manager,
        ORGANIZATION_ID,
        BUSINESS_ID,
      );
    });

    it('throws BusinessNotFoundException before reading onboardings of an unknown or foreign id', async () => {
      const { sut, businessesRepository } = createSut();
      businessesRepository.findById.mockResolvedValue(null);

      await expect(sut.listOnboardings(BUSINESS_ID)).rejects.toBeInstanceOf(
        BusinessNotFoundException,
      );
      expect(businessesRepository.findOnboardings).not.toHaveBeenCalled();
    });
  });
});
