import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Resending undelivered notifications (ADR 0079): the outbox row gets the event's own id and the
 * time of its last attempt.
 *
 * `event_id` and `last_attempted_at` are added nullable. `event_id` is backfilled from the
 * payload's `event.id` and only then made NOT NULL; the unique index follows, so a resend can find
 * a row by the id the integrator holds. `last_attempted_at` is backfilled from `updated_at` for
 * rows that were attempted, the closest record there is. The partial index serves the list of
 * `ERROR` rows per organization, in its order.
 *
 * Runs in TypeORM's one transaction, so the indexes are plain `CREATE INDEX`, not `CONCURRENTLY`
 * (which cannot run inside a transaction): the project is greenfield and the outbox is small.
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class ClientWebhookOutboxResend0023 implements MigrationInterface {
  name = '0023_client_webhook_outbox_resend_2057788800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('ALTER TABLE client_webhook_outbox ADD COLUMN event_id UUID');
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox ADD COLUMN last_attempted_at TIMESTAMPTZ',
    );

    await queryRunner.query(`
      UPDATE client_webhook_outbox
        SET event_id = (payload->'event'->>'id')::uuid
    `);
    await queryRunner.query(`
      UPDATE client_webhook_outbox
        SET last_attempted_at = updated_at
        WHERE attempts > 0
    `);

    await queryRunner.query('ALTER TABLE client_webhook_outbox ALTER COLUMN event_id SET NOT NULL');
    await queryRunner.query(
      'CREATE UNIQUE INDEX uq_client_webhook_outbox_event_id ON client_webhook_outbox (event_id)',
    );
    await queryRunner.query(`
      CREATE INDEX idx_client_webhook_outbox_undelivered
      ON client_webhook_outbox (organization_id, last_attempted_at DESC NULLS LAST, id)
      WHERE status = 'ERROR'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP INDEX IF EXISTS idx_client_webhook_outbox_undelivered');
    await queryRunner.query('DROP INDEX IF EXISTS uq_client_webhook_outbox_event_id');
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP COLUMN IF EXISTS last_attempted_at',
    );
    await queryRunner.query('ALTER TABLE client_webhook_outbox DROP COLUMN IF EXISTS event_id');
  }
}
