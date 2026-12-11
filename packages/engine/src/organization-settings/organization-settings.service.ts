import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { DEFAULT_LOCAL_RECORD, type LocalRecord } from './domain/local-record';
import { OrganizationSettingsRepository } from './organization-settings.repository';

export type OrganizationSettings = { localRecord: LocalRecord };

/** The default organization's settings (ADR 0065). An organization without a row reads as the default. */
@Injectable()
export class OrganizationSettingsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: OrganizationSettingsRepository,
    private readonly organizationsRepository: OrganizationsRepository,
    private readonly auditService: AuditService,
  ) {}

  /** What a send-customer-data step keeps for this organization, for Story 3.3 to resolve at run time. */
  async getLocalRecord(manager: EntityManager, organizationId: string): Promise<LocalRecord> {
    const row = await this.repository.findByOrganizationId(manager, organizationId);

    return row?.localRecord ?? DEFAULT_LOCAL_RECORD;
  }

  async getSettings(): Promise<OrganizationSettings> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);

    return { localRecord: await this.getLocalRecord(manager, organizationId) };
  }

  /**
   * Takes a per-organization lock first, so two concurrent changes cannot both see the old value
   * and both audit it. Writes only when the value differs, then records one audit row in its own transaction after the
   * write commits. An unchanged value writes nothing and audits nothing.
   */
  async updateSettings(
    input: OrganizationSettings,
    actorId: string,
  ): Promise<OrganizationSettings> {
    const { organizationId, from } = await this.dataSource.transaction(async (manager) => {
      const id = await this.organizationsRepository.getDefaultId(manager);
      await this.repository.lock(manager, id);
      const current = await this.getLocalRecord(manager, id);

      if (current !== input.localRecord) {
        await this.repository.upsertLocalRecord(manager, id, input.localRecord);
      }

      return { organizationId: id, from: current };
    });

    if (from !== input.localRecord) {
      await this.auditService.logOrganizationSettingsChange(this.dataSource, {
        action: 'organization.settings_changed',
        actorId,
        resourceId: organizationId,
        metadata: { setting: 'localRecord', from, to: input.localRecord },
      });
    }

    return { localRecord: input.localRecord };
  }
}
