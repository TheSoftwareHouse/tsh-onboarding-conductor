import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import type { OrganizationSettingsAuditMetadata } from '../audit/audit.types';
import type { AppConfig } from '../config/app.config';
import { NodeEnv } from '../config/environment.config';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { parseHttpUrl } from '../utils/http-url/parse-http-url';
import { DEFAULT_LOCAL_RECORD, type LocalRecord } from './domain/local-record';
import { InvalidNotificationAddressException } from './errors/invalid-notification-address.exception';
import { OrganizationSettingsRepository } from './organization-settings.repository';

/** `new URL` silently drops surrounding spaces and inner tabs and newlines; an address is stored as typed. */
const WHITESPACE = /\s/;

export type OrganizationSettings = {
  localRecord: LocalRecord;
  /** Where events no workflow triggered are sent; null while no address is set. */
  generalNotificationUrl: string | null;
};

/** The default organization's settings (ADR 0065). An organization without a row reads as the default. */
@Injectable()
export class OrganizationSettingsService {
  private readonly isProduction: boolean;

  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: OrganizationSettingsRepository,
    private readonly organizationsRepository: OrganizationsRepository,
    private readonly auditService: AuditService,
    configService: ConfigService<AppConfig, true>,
  ) {
    this.isProduction = configService.getOrThrow<string>('NODE_ENV') === NodeEnv.PRODUCTION;
  }

  /** What a send-customer-data step keeps for this organization, for Story 3.3 to resolve at run time. */
  async getLocalRecord(manager: EntityManager, organizationId: string): Promise<LocalRecord> {
    const row = await this.repository.findByOrganizationId(manager, organizationId);

    return row?.localRecord ?? DEFAULT_LOCAL_RECORD;
  }

  /** The organization's general notification address, or `undefined` while none is set. */
  async findGeneralNotificationUrl(
    manager: EntityManager,
    organizationId: string,
  ): Promise<string | undefined> {
    const row = await this.repository.findByOrganizationId(manager, organizationId);

    return row?.generalNotificationUrl ?? undefined;
  }

  async getSettings(): Promise<OrganizationSettings> {
    const manager = this.dataSource.manager;
    const organizationId = await this.organizationsRepository.getDefaultId(manager);

    return this.readSettings(manager, organizationId);
  }

  /**
   * Applies the settings the input names and leaves the others as they are. Takes a
   * per-organization lock first, so two concurrent changes cannot both see the old value and both
   * audit it. Writes only when a value differs, then records one audit row per changed setting in
   * its own transaction after the write commits. An unchanged value writes nothing and audits
   * nothing.
   */
  async updateSettings(
    input: Partial<OrganizationSettings>,
    actorId: string,
  ): Promise<OrganizationSettings> {
    if (
      typeof input.generalNotificationUrl === 'string' &&
      (WHITESPACE.test(input.generalNotificationUrl) ||
        parseHttpUrl(input.generalNotificationUrl, this.isProduction) === undefined)
    ) {
      throw new InvalidNotificationAddressException();
    }

    const { organizationId, settings, changes } = await this.dataSource.transaction(
      async (manager) => {
        const id = await this.organizationsRepository.getDefaultId(manager);
        await this.repository.lock(manager, id);
        const current = await this.readSettings(manager, id);
        const next: OrganizationSettings = {
          localRecord: input.localRecord ?? current.localRecord,
          generalNotificationUrl:
            input.generalNotificationUrl === undefined
              ? current.generalNotificationUrl
              : input.generalNotificationUrl,
        };
        const changed: OrganizationSettingsAuditMetadata[] = [];

        if (next.localRecord !== current.localRecord) {
          changed.push({ setting: 'localRecord', from: current.localRecord, to: next.localRecord });
        }

        if (next.generalNotificationUrl !== current.generalNotificationUrl) {
          changed.push({
            setting: 'generalNotificationUrl',
            from: current.generalNotificationUrl,
            to: next.generalNotificationUrl,
          });
        }

        if (changed.length > 0) {
          await this.repository.upsert(manager, id, next);
        }

        return { organizationId: id, settings: next, changes: changed };
      },
    );

    for (const metadata of changes) {
      await this.auditService.logOrganizationSettingsChange(this.dataSource, {
        action: 'organization.settings_changed',
        actorId,
        resourceId: organizationId,
        metadata,
      });
    }

    return settings;
  }

  private async readSettings(
    manager: EntityManager,
    organizationId: string,
  ): Promise<OrganizationSettings> {
    const row = await this.repository.findByOrganizationId(manager, organizationId);

    return {
      localRecord: row?.localRecord ?? DEFAULT_LOCAL_RECORD,
      generalNotificationUrl: row?.generalNotificationUrl ?? null,
    };
  }
}
