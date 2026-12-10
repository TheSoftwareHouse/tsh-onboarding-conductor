import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Validates the CHECK that 0011 added `NOT VALID`. `VALIDATE CONSTRAINT` scans the table under
 * SHARE UPDATE EXCLUSIVE, which does not block reads or writes, so no `lock_timeout` is needed.
 * Kept apart from 0011 so the scan never runs under that migration's ACCESS EXCLUSIVE locks.
 */
export class ValidateLocalRecordCheck0012 implements MigrationInterface {
  name = '0012_validate_local_record_check_2056838400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE customer_data_deliveries VALIDATE CONSTRAINT chk_customer_data_deliveries_local_record',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // A validated CHECK cannot be un-validated; re-adding it NOT VALID restores the 0011 state.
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
