import { EntityManager, Repository } from 'typeorm';
import { OrganizationSettingsEntity } from './entity/organization-settings.entity';
import { OrganizationSettingsRepository } from './organization-settings.repository';

describe('OrganizationSettingsRepository', () => {
  const createHarness = () => {
    const entityRepositoryMock = {
      findOne: jest.fn().mockResolvedValue(null),
    } as unknown as Repository<OrganizationSettingsEntity>;
    const manager = {
      query: jest.fn().mockResolvedValue(undefined),
      getRepository: jest.fn().mockReturnValue(entityRepositoryMock),
    } as unknown as EntityManager;

    return { sut: new OrganizationSettingsRepository(), manager, entityRepositoryMock };
  };

  it('reads the row for an organization', async () => {
    const harness = createHarness();

    await harness.sut.findByOrganizationId(harness.manager, 'org-1');

    expect(harness.manager.getRepository).toHaveBeenCalledWith(OrganizationSettingsEntity);
    expect(harness.entityRepositoryMock.findOne).toHaveBeenCalledWith({
      where: { organizationId: 'org-1' },
    });
  });

  it('takes a namespaced transaction-scoped advisory lock', async () => {
    const harness = createHarness();

    await harness.sut.lock(harness.manager, 'org-1');

    expect(harness.manager.query).toHaveBeenCalledWith(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      ['organization-settings:org-1'],
    );
  });

  it('upserts both settings on the primary key and stamps updated_at itself', async () => {
    const harness = createHarness();

    await harness.sut.upsert(harness.manager, 'org-1', {
      localRecord: 'essentials',
      generalNotificationUrl: 'https://client.example.com/hook',
    });

    const [sql, parameters] = (harness.manager.query as jest.Mock).mock.calls[0];
    expect(sql).toContain('INSERT INTO organization_settings');
    expect(sql).toContain('ON CONFLICT ON CONSTRAINT pk_organization_settings DO UPDATE');
    expect(sql).toContain('updated_at = now()');
    expect(sql).toContain('general_notification_url = EXCLUDED.general_notification_url');
    expect(parameters).toEqual(['org-1', 'essentials', 'https://client.example.com/hook']);
  });
});
