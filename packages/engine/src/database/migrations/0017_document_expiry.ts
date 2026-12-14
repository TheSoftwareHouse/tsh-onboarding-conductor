import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Document expiry (ADR 0070): one nullable `jsonb` column on `customers` and one on
 * `onboardings`. Both are nullable with no default, so there is nothing to backfill and no table
 * rewrite; each statement is metadata only and takes a brief ACCESS EXCLUSIVE lock. Runs in
 * TypeORM's one transaction; `lock_timeout` turns a blocked lock into a failed boot instead of a
 * hang.
 */
export class DocumentExpiry0017 implements MigrationInterface {
  name = '0017_document_expiry_2057270400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('ALTER TABLE customers ADD COLUMN document_expiry JSONB NULL');
    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN document_expiry JSONB NULL');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN IF EXISTS document_expiry');
    await queryRunner.query('ALTER TABLE customers DROP COLUMN IF EXISTS document_expiry');
  }
}
