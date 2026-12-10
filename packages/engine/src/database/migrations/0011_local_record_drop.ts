import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-step local-record choice (Story 3.3): three new nullable or constant-default columns and a
 * CHECK added `NOT VALID`. Every statement is metadata only (no table rewrite; a constant default
 * is not a rewrite on PostgreSQL 11+) and takes a brief ACCESS EXCLUSIVE lock; `NOT VALID` skips
 * the scan of existing rows, which 0012 validates under a lock that does not block traffic. Runs
 * in TypeORM's one transaction; `lock_timeout` turns a blocked lock into a failed boot instead of
 * a hang. Existing deliveries read `full`: none before this story dropped anything.
 */
export class LocalRecordDrop0011 implements MigrationInterface {
  name = '0011_local_record_drop_2056752000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(
      'ALTER TABLE onboardings ADD COLUMN local_record_dropped_at TIMESTAMPTZ NULL',
    );
    await queryRunner.query(
      'ALTER TABLE onboarding_documents ADD COLUMN erased_at TIMESTAMPTZ NULL',
    );
    await queryRunner.query(
      "ALTER TABLE customer_data_deliveries ADD COLUMN local_record TEXT NOT NULL DEFAULT 'full'",
    );
    await queryRunner.query(`
      ALTER TABLE customer_data_deliveries
        ADD CONSTRAINT chk_customer_data_deliveries_local_record
        CHECK (local_record IN ('full', 'essentials')) NOT VALID
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(
      'ALTER TABLE customer_data_deliveries DROP CONSTRAINT IF EXISTS chk_customer_data_deliveries_local_record',
    );
    await queryRunner.query(
      'ALTER TABLE customer_data_deliveries DROP COLUMN IF EXISTS local_record',
    );
    await queryRunner.query('ALTER TABLE onboarding_documents DROP COLUMN IF EXISTS erased_at');
    await queryRunner.query(
      'ALTER TABLE onboardings DROP COLUMN IF EXISTS local_record_dropped_at',
    );
  }
}
