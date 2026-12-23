import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The organization's general notification address and the "unsent" outbox row (ADR 0080).
 *
 * `organization_settings.general_notification_url` is nullable: no row, or NULL, means no address
 * is set. The outbox may now hold an event that no onboarding triggered (`onboarding_id` NULL) and
 * one that was never sent for lack of an address (`endpoint_url` NULL). Two CHECKs keep that
 * honest: an `onboarding.*` event still needs its onboarding, and a row without an endpoint can
 * only be an untouched `ERROR` row. The event type list gains `business.stakeholders_updated`.
 *
 * `down` deletes the business events first, so `NOT NULL` and the old event type list can be
 * restored.
 *
 * Runs in TypeORM's one transaction as plain DDL: the project is greenfield and both tables are
 * small, so the brief `ACCESS EXCLUSIVE` locks and the constraint scans cost nothing.
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class GeneralNotificationAddress0024 implements MigrationInterface {
  name = '0024_general_notification_address_2057875200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(
      'ALTER TABLE organization_settings ADD COLUMN general_notification_url TEXT NULL',
    );
    await queryRunner.query(`
      ALTER TABLE organization_settings
        ADD CONSTRAINT chk_organization_settings_general_notification_url_nonempty
        CHECK (general_notification_url IS NULL OR btrim(general_notification_url) <> '')
    `);

    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN onboarding_id DROP NOT NULL',
    );
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN endpoint_url DROP NOT NULL',
    );

    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT chk_client_webhook_outbox_event_type',
    );
    await queryRunner.query(`
      ALTER TABLE client_webhook_outbox
        ADD CONSTRAINT chk_client_webhook_outbox_event_type
        CHECK (
          event_type IN (
            'onboarding.created',
            'onboarding.state_changed',
            'onboarding.agreement_pending',
            'business.stakeholders_updated'
          )
        )
    `);
    await queryRunner.query(`
      ALTER TABLE client_webhook_outbox
        ADD CONSTRAINT chk_client_webhook_outbox_onboarding_event_has_onboarding
        CHECK (event_type NOT LIKE 'onboarding.%' OR onboarding_id IS NOT NULL)
    `);
    await queryRunner.query(`
      ALTER TABLE client_webhook_outbox
        ADD CONSTRAINT chk_client_webhook_outbox_unsent_shape
        CHECK (
          endpoint_url IS NOT NULL
          OR (status = 'ERROR' AND attempts = 0 AND last_attempted_at IS NULL)
        )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(
      `DELETE FROM client_webhook_outbox WHERE event_type = 'business.stakeholders_updated'`,
    );

    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS chk_client_webhook_outbox_unsent_shape',
    );
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS chk_client_webhook_outbox_onboarding_event_has_onboarding',
    );
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS chk_client_webhook_outbox_event_type',
    );
    await queryRunner.query(`
      ALTER TABLE client_webhook_outbox
        ADD CONSTRAINT chk_client_webhook_outbox_event_type
        CHECK (
          event_type IN (
            'onboarding.created',
            'onboarding.state_changed',
            'onboarding.agreement_pending'
          )
        )
    `);

    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN endpoint_url SET NOT NULL',
    );
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN onboarding_id SET NOT NULL',
    );

    await queryRunner.query(
      'ALTER TABLE organization_settings DROP CONSTRAINT IF EXISTS chk_organization_settings_general_notification_url_nonempty',
    );
    await queryRunner.query(
      'ALTER TABLE organization_settings DROP COLUMN IF EXISTS general_notification_url',
    );
  }
}
