import { EntityManager } from 'typeorm';
import { OrganizationSettingsEntity } from './entity/organization-settings.entity';

/** Namespaces the advisory-lock key so it cannot equal a connector id, which `ConnectorsRepository.lock` hashes bare. */
const LOCK_KEY_PREFIX = 'organization-settings:';

/** Moves an organization's settings row in and out of Postgres. */
export class OrganizationSettingsRepository {
  /**
   * Serializes read-compare-write on one organization's settings for the rest of the calling
   * transaction. A row lock cannot cover the first write, which has no row yet; the advisory lock
   * is released by Postgres on commit or rollback.
   */
  async lock(manager: EntityManager, organizationId: string): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `${LOCK_KEY_PREFIX}${organizationId}`,
    ]);
  }

  /** The stored row, or `null` while the organization has never had a setting written. */
  async findByOrganizationId(
    manager: EntityManager,
    organizationId: string,
  ): Promise<OrganizationSettingsEntity | null> {
    return manager.getRepository(OrganizationSettingsEntity).findOne({ where: { organizationId } });
  }

  /**
   * Inserts the organization's row on the first write and overwrites both settings on every later
   * one. `updated_at` is set here because `@UpdateDateColumn` fires only on TypeORM `save`.
   */
  async upsert(
    manager: EntityManager,
    organizationId: string,
    settings: Pick<OrganizationSettingsEntity, 'localRecord' | 'generalNotificationUrl'>,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO organization_settings (organization_id, local_record, general_notification_url, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT ON CONSTRAINT pk_organization_settings DO UPDATE
         SET local_record = EXCLUDED.local_record,
             general_notification_url = EXCLUDED.general_notification_url,
             updated_at = now()`,
      [organizationId, settings.localRecord, settings.generalNotificationUrl],
    );
  }
}
