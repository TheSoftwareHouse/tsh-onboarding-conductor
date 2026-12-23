import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import type { OrganizationSettingsEntity } from './entity/organization-settings.entity';
import { InvalidNotificationAddressException } from './errors/invalid-notification-address.exception';
import { OrganizationSettingsRepository } from './organization-settings.repository';
import { OrganizationSettingsService } from './organization-settings.service';

const ORGANIZATION_ID = 'org-1';
const OPERATOR = 'operator-1';
const ADDRESS = 'https://client.example.com/notifications';

function createSut(
  row: Partial<OrganizationSettingsEntity> | null = null,
  nodeEnv = 'development',
) {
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
    upsert: jest.fn().mockImplementation(() => {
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
      { getOrThrow: jest.fn().mockReturnValue(nodeEnv) } as unknown as ConfigService<never, true>,
    ),
  };
}

describe('OrganizationSettingsService', () => {
  describe('getSettings', () => {
    it('reads full when the organization has no row', async () => {
      const { sut } = createSut(null);

      await expect(sut.getSettings()).resolves.toEqual({
        localRecord: 'full',
        generalNotificationUrl: null,
      });
    });

    it('reads the stored value', async () => {
      const { sut } = createSut({ localRecord: 'essentials', generalNotificationUrl: ADDRESS });

      await expect(sut.getSettings()).resolves.toEqual({
        localRecord: 'essentials',
        generalNotificationUrl: ADDRESS,
      });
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

  describe('findGeneralNotificationUrl', () => {
    it('returns undefined when the organization has no row', async () => {
      const harness = createSut(null);

      await expect(
        harness.sut.findGeneralNotificationUrl(harness.manager, ORGANIZATION_ID),
      ).resolves.toBeUndefined();
    });

    it('returns undefined when the row has no address', async () => {
      const harness = createSut({ localRecord: 'full', generalNotificationUrl: null });

      await expect(
        harness.sut.findGeneralNotificationUrl(harness.manager, ORGANIZATION_ID),
      ).resolves.toBeUndefined();
    });

    it('returns the stored address', async () => {
      const harness = createSut({ localRecord: 'full', generalNotificationUrl: ADDRESS });

      await expect(
        harness.sut.findGeneralNotificationUrl(harness.manager, ORGANIZATION_ID),
      ).resolves.toBe(ADDRESS);
    });
  });

  describe('updateSettings', () => {
    it('upserts a changed value and audits once, after the transaction commits', async () => {
      const harness = createSut({ localRecord: 'full', generalNotificationUrl: null });

      const result = await harness.sut.updateSettings({ localRecord: 'essentials' }, OPERATOR);

      expect(result).toEqual({ localRecord: 'essentials', generalNotificationUrl: null });
      expect(harness.repository.upsert).toHaveBeenCalledWith(harness.manager, ORGANIZATION_ID, {
        localRecord: 'essentials',
        generalNotificationUrl: null,
      });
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

    it('treats a missing row as full with no address when comparing', async () => {
      const harness = createSut(null);

      await harness.sut.updateSettings({ localRecord: 'essentials' }, OPERATOR);

      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'localRecord', from: 'full', to: 'essentials' },
        }),
      );
    });

    it('sets the address and keeps localRecord, auditing from null', async () => {
      const harness = createSut({ localRecord: 'essentials', generalNotificationUrl: null });

      const result = await harness.sut.updateSettings(
        { generalNotificationUrl: ADDRESS },
        OPERATOR,
      );

      expect(result).toEqual({ localRecord: 'essentials', generalNotificationUrl: ADDRESS });
      expect(harness.repository.upsert).toHaveBeenCalledWith(harness.manager, ORGANIZATION_ID, {
        localRecord: 'essentials',
        generalNotificationUrl: ADDRESS,
      });
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledTimes(1);
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'generalNotificationUrl', from: null, to: ADDRESS },
        }),
      );
    });

    it('changes the address and audits both values', async () => {
      const harness = createSut({ localRecord: 'full', generalNotificationUrl: ADDRESS });
      const next = 'https://other.example.com/hook';

      await harness.sut.updateSettings({ generalNotificationUrl: next }, OPERATOR);

      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'generalNotificationUrl', from: ADDRESS, to: next },
        }),
      );
    });

    it('clears the address with null and audits to null', async () => {
      const harness = createSut({ localRecord: 'full', generalNotificationUrl: ADDRESS });

      const result = await harness.sut.updateSettings({ generalNotificationUrl: null }, OPERATOR);

      expect(result).toEqual({ localRecord: 'full', generalNotificationUrl: null });
      expect(harness.repository.upsert).toHaveBeenCalledWith(harness.manager, ORGANIZATION_ID, {
        localRecord: 'full',
        generalNotificationUrl: null,
      });
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledWith(
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'generalNotificationUrl', from: ADDRESS, to: null },
        }),
      );
    });

    it('writes one audit row per changed setting when both change', async () => {
      const harness = createSut({ localRecord: 'full', generalNotificationUrl: null });

      await harness.sut.updateSettings(
        { localRecord: 'essentials', generalNotificationUrl: ADDRESS },
        OPERATOR,
      );

      expect(harness.repository.upsert).toHaveBeenCalledTimes(1);
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledTimes(2);
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenNthCalledWith(
        1,
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'localRecord', from: 'full', to: 'essentials' },
        }),
      );
      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenNthCalledWith(
        2,
        harness.dataSource,
        expect.objectContaining({
          metadata: { setting: 'generalNotificationUrl', from: null, to: ADDRESS },
        }),
      );
    });

    it('audits only the setting that changed when the other is sent unchanged', async () => {
      const harness = createSut({ localRecord: 'essentials', generalNotificationUrl: null });

      await harness.sut.updateSettings(
        { localRecord: 'essentials', generalNotificationUrl: ADDRESS },
        OPERATOR,
      );

      expect(harness.auditService.logOrganizationSettingsChange).toHaveBeenCalledTimes(1);
    });

    it('neither writes nor audits an unchanged value', async () => {
      const harness = createSut({ localRecord: 'essentials', generalNotificationUrl: ADDRESS });

      const result = await harness.sut.updateSettings(
        { localRecord: 'essentials', generalNotificationUrl: ADDRESS },
        OPERATOR,
      );

      expect(result).toEqual({ localRecord: 'essentials', generalNotificationUrl: ADDRESS });
      expect(harness.repository.upsert).not.toHaveBeenCalled();
      expect(harness.auditService.logOrganizationSettingsChange).not.toHaveBeenCalled();
      expect(harness.events).toEqual(['lock', 'read', 'commit']);
    });

    it('neither writes nor audits clearing an address that is not set', async () => {
      const harness = createSut(null);

      await harness.sut.updateSettings({ generalNotificationUrl: null }, OPERATOR);

      expect(harness.repository.upsert).not.toHaveBeenCalled();
      expect(harness.auditService.logOrganizationSettingsChange).not.toHaveBeenCalled();
    });

    it('neither writes nor audits setting full on an organization with no row', async () => {
      const harness = createSut(null);

      await harness.sut.updateSettings({ localRecord: 'full' }, OPERATOR);

      expect(harness.repository.upsert).not.toHaveBeenCalled();
      expect(harness.auditService.logOrganizationSettingsChange).not.toHaveBeenCalled();
    });

    it.each([
      'not a url',
      'ftp://client.example.com',
      'https://user:pw@client.example.com',
      `  ${ADDRESS}  `,
      'https://client.example.com\n/hook',
    ])('rejects the invalid address %j before touching the database', async (value) => {
      const harness = createSut(null);

      await expect(
        harness.sut.updateSettings({ generalNotificationUrl: value }, OPERATOR),
      ).rejects.toBeInstanceOf(InvalidNotificationAddressException);

      expect(harness.dataSource.transaction).not.toHaveBeenCalled();
      expect(harness.auditService.logOrganizationSettingsChange).not.toHaveBeenCalled();
    });

    it('rejects plain http in production', async () => {
      const harness = createSut(null, 'production');

      await expect(
        harness.sut.updateSettings(
          { generalNotificationUrl: 'http://client.example.com' },
          OPERATOR,
        ),
      ).rejects.toBeInstanceOf(InvalidNotificationAddressException);
    });
  });
});
