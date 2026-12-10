import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Validates the CHECK that 0012 added `NOT VALID`. `VALIDATE CONSTRAINT` scans the table under
 * SHARE UPDATE EXCLUSIVE, which does not block reads or writes, so no `lock_timeout` is needed.
 * Kept apart from 0012 so that, where 0012 has already run on its own, the scan holds no ACCESS
 * EXCLUSIVE lock. Under TypeORM's default `migrationsTransactionMode: 'all'` both run in one
 * transaction; the table is new and small, so the scan is still instant.
 */
export class ValidateLocalRecordCheck0013 implements MigrationInterface {
  name = '0013_validate_local_record_check_2056924800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE customer_data_deliveries VALIDATE CONSTRAINT chk_customer_data_deliveries_local_record',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // A validated CHECK cannot be un-validated; re-adding it NOT VALID restores the 0012 state.
    await queryRunner.query(
      'ALTER TABLE customer_data_deliveries DROP CONSTRAINT IF EXISTS chk_customer_data_deliveries_local_record',
    );
    await queryRunner.query(`
      ALTER TABLE customer_data_deliveries
        ADD CONSTRAINT chk_customer_data_deliveries_local_record
        CHECK (local_record IN ('full', 'essentials')) NOT VALID
    `);
  }
}
