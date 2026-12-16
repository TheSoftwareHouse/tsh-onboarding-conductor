import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Customer data kept in the Conductor (ADR 0072): `kept_data`, a nullable `jsonb` the encryption
 * sweep seals, and `kept_data_updated_at`, a nullable `timestamptz`, on `customers`. Both are
 * nullable with no default, so there is nothing to backfill and no table rewrite. Each `ADD COLUMN`
 * changes only the catalogue, but takes an ACCESS EXCLUSIVE lock that is held until the migration
 * transaction commits, not released after the statement. Runs in TypeORM's one transaction;
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 *
 * The partial index keeps the sweep's steady-state probe free: it holds only a `kept_data` still
 * stored as plain JSON, so it is empty once every value is sealed and never lists the many rows
 * where nothing is kept (`NULL`). Like `0017`'s, it is built in this transaction rather than
 * `CONCURRENTLY`, which TypeORM refuses here (see `0008`).
 *
 * The build scans the whole `customers` table while the ACCESS EXCLUSIVE lock from `ADD COLUMN` is
 * still held, because the index predicate names the new column and so cannot go first. For the
 * length of the scan every read and every write of `customers` waits, reads included, not only
 * writes as under a `SHARE` lock.
 */
export class CustomerKeptData0019 implements MigrationInterface {
  name = '0019_customer_kept_data_2057443200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('ALTER TABLE customers ADD COLUMN kept_data JSONB NULL');
    await queryRunner.query(
      'ALTER TABLE customers ADD COLUMN kept_data_updated_at TIMESTAMPTZ NULL',
    );

    await queryRunner.query(`
      CREATE INDEX idx_customers_plaintext_kept_data
      ON customers (id)
      WHERE NOT (kept_data ? '__tsh_enc')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP INDEX IF EXISTS idx_customers_plaintext_kept_data');
    await queryRunner.query('ALTER TABLE customers DROP COLUMN IF EXISTS kept_data_updated_at');
    await queryRunner.query('ALTER TABLE customers DROP COLUMN IF EXISTS kept_data');
  }
}
