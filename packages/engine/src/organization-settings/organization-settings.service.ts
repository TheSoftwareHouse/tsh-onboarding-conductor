import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { DEFAULT_LOCAL_RECORD, type LocalRecord } from './domain/local-record';
import { OrganizationSettingsRepository } from './organization-settings.repository';

export type OrganizationSettings = { localRecord: LocalRecord };

/** An organization's settings (ADR 0065). An organization without a row reads as the default. */
@Injectable()
export class OrganizationSettingsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: OrganizationSettingsRepository,
    private readonly auditService: AuditService,
  ) {}

  /** What a send-customer-data step keeps for this organization, for Story 3.3 to resolve at run time. */
  async getLocalRecord(manager: EntityManager, organizationId: string): Promise<LocalRecord> {
    const row = await this.repository.findByOrganizationId(manager, organizationId);

    return row?.localRecord ?? DEFAULT_LOCAL_RECORD;
  }

  async getSettings(organizationId: string): Promise<OrganizationSettings> {
    return {
      localRecord: await this.getLocalRecord(this.dataSource.manager, organizationId),
    };
  }

  /**
   * Takes a per-organization lock first, so two concurrent changes cannot both see the old value
   * and both audit it. Writes only when the value differs, then records one audit row in its own transaction after the
   * write commits. An unchanged value writes nothing and audits nothing.
   */
  async updateSettings(
    organizationId: string,
    input: OrganizationSettings,
    actorId: string,
  ): Promise<OrganizationSettings> {
    const from = await this.dataSource.transaction(async (manager) => {
      await this.repository.lock(manager, organizationId);
      const current = await this.getLocalRecord(manager, organizationId);

      if (current !== input.localRecord) {
        await this.repository.upsertLocalRecord(manager, organizationId, input.localRecord);
      }

      return current;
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
