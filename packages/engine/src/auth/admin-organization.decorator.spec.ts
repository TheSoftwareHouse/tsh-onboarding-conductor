import type { DataSource, EntityManager } from 'typeorm';
import type { OrganizationsRepository } from '../organizations/organizations.repository';
import { AdminOrganizationPipe } from './admin-organization.decorator';

function createSut() {
  const manager = {} as EntityManager;
  const organizationsRepository = {
    getDefaultId: jest.fn().mockResolvedValue('default-org'),
  } as unknown as jest.Mocked<OrganizationsRepository>;
  const sut = new AdminOrganizationPipe({ manager } as DataSource, organizationsRepository);

  return { sut, manager, organizationsRepository };
}

describe('AdminOrganizationPipe', () => {
  it('returns the active organization of the session', async () => {
    const { sut, organizationsRepository } = createSut();

    await expect(sut.transform('org-1')).resolves.toBe('org-1');

    expect(organizationsRepository.getDefaultId).not.toHaveBeenCalled();
  });

  it('falls back to the default organization when the active one is null', async () => {
    const { sut, manager, organizationsRepository } = createSut();

    await expect(sut.transform(null)).resolves.toBe('default-org');

    expect(organizationsRepository.getDefaultId).toHaveBeenCalledWith(manager);
  });
});
