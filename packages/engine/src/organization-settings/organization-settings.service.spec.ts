import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import type { OrganizationSettingsEntity } from './entity/organization-settings.entity';
import { OrganizationSettingsRepository } from './organization-settings.repository';
import { OrganizationSettingsService } from './organization-settings.service';

const ORGANIZATION_ID = 'org-1';
const OPERATOR = 'operator-1';

function createSut(row: Partial<OrganizationSettingsEntity> | null = null) {
  const events: string[] = [];
  const manager = {} as EntityManager;
  const dataSource = {
    manager,
    transaction: jest.fn(async (work: (m: EntityManager) => Promise<unknown>) => {
      const result = await work(manager);
      events.push('commit');

      return result;
    }),
  } as unknown as jest.Mocked<DataSource>;
  const repository = {
    lock: jest.fn().mockImplementation(() => {
      events.push('lock');

      return Promise.resolve();
    }),
    findByOrganizationId: jest.fn().mockImplementation(() => {
      events.push('read');

      return Promise.resolve(row);
    }),
    upsertLocalRecord: jest.fn().mockImplementation(() => {
      events.push('upsert');

      return Promise.resolve();
    }),
  } as unknown as jest.Mocked<OrganizationSettingsRepository>;
  const organizationsRepository = {
    getDefaultId: jest.fn().mockResolvedValue(ORGANIZATION_ID),
  } as unknown as jest.Mocked<OrganizationsRepository>;
  const auditService = {
    logOrganizationSettingsChange: jest.fn().mockImplementation(() => {
      events.push('audit');

      return Promise.resolve();
    }),
  } as unknown as jest.Mocked<AuditService>;

  return {
    events,
    manager,
    dataSource,
    repository,
    auditService,
    sut: new OrganizationSettingsService(
      dataSource,
      repository,
      organizationsRepository,
      auditService,
    ),
  };
}

describe('OrganizationSettingsService', () => {
  describe('getSettings', () => {
    it('reads full when the organization has no row', async () => {
      const { sut } = createSut(null);

      await expect(sut.getSettings()).resolves.toEqual({ localRecord: 'full' });
    });

    it('reads the stored value', async () => {
      const { sut } = createSut({ localRecord: 'essentials' });

      await expect(sut.getSettings()).resolves.toEqual({ localRecord: 'essentials' });
    });
  });

  describe('getLocalRecord', () => {
    it('reads the value of the given organization, defaulting to full', async () => {
      const harness = createSut(null);

      await expect(harness.sut.getLocalRecord(harness.manager, 'org-9')).resolves.toBe('full');
      expect(harness.repository.findByOrganizationId).toHaveBeenCalledWith(
        harness.manager,
        'org-9',
      );
    });
  });

  describe('updateSettings', () => {
    it('upserts a changed value and audits once, after the transaction commits', async () => {
      const harness = createSut({ localRecord: 'full' });

      const result = await harness.sut.updateSettings({ localRecord: 'essentials' }, OPERATOR);

      expect(result).toEqual({ localRecord: 'essentials' });
      expect(harness.repository.upsertLocalRecord).toHaveBeenCalledWith(
        harness.manager,
        ORGANIZATION_ID,
        'essentials',
      );
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledTimes(1);
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledWith(
        harness.dataSource,
        {
          action: 'organization.settings_changed',
          actorId: OPERATOR,
          resourceId: ORGANIZATION_ID,
          metadata: { setting: 'localRecord', from: 'full', to: 'essentials' },
        },
      );
      expect(harness.events).toEqual(['lock', 'read', 'upsert', 'commit', 'audit']);
    });

    it('treats a missing row as full when comparing', async () => {
      const harness = createSut(null);

      await harness.sut.updateSettings({ localRecord: 'essentials' }, OPERATOR);

      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'localRecord', from: 'full', to: 'essentials' },
        }),
      );
    });

    it('neither writes nor audits an unchanged value', async () => {
      const harness = createSut({ localRecord: 'essentials' });

      const result = await harness.sut.updateSettings({ localRecord: 'essentials' }, OPERATOR);

      expect(result).toEqual({ localRecord: 'essentials' });
      expect(harness.repository.upsertLocalRecord).not.toHaveBeenCalled();
      expect(harness.auditService.logOrganizationSettingsChange).not.toHaveBeenCalled();
      expect(harness.events).toEqual(['lock', 'read', 'commit']);
    });

    it('neither writes nor audits setting full on an organization with no row', async () => {
      const harness = createSut(null);

      await harness.sut.updateSettings({ localRecord: 'full' }, OPERATOR);

      expect(harness.repository.upsertLocalRecord).not.toHaveBeenCalled();
      expect(harness.auditService.logOrganizationSettingsChange).not.toHaveBeenCalled();
    });
  });
});
