import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes the park's connector and provider reference, so a provider callback that carries only
 * its own reference finds the onboarding (ADR 0063). A plain `CREATE INDEX`, not `CONCURRENTLY`:
 * the engine runs every migration in TypeORM's one transaction, where `CONCURRENTLY` is refused,
 * and a per-migration `transaction = false` makes TypeORM throw in that mode. The index is partial
 * (only parked onboardings) on a small table, so the build holds its write-blocking lock briefly;
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class IndexOnboardingsPendingConnectorReference0008 implements MigrationInterface {
  name = '0008_index_onboardings_pending_connector_reference_2056492800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE INDEX idx_onboardings_pending_connector_reference
        ON onboardings ((pending_connector->>'connectorId'), (pending_connector->>'providerReference'))
        WHERE pending_connector IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP INDEX IF EXISTS idx_onboardings_pending_connector_reference');
  }
}
