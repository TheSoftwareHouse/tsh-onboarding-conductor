import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Document expiry (ADR 0070): one nullable `jsonb` column on `customers` and one on
 * `onboardings`. Both are nullable with no default, so there is nothing to backfill and no table
 * rewrite. Each `ADD COLUMN` changes only the catalogue, but takes an ACCESS EXCLUSIVE lock that
 * is held until the migration transaction commits, not released after the statement. Runs in
 * TypeORM's one transaction; `lock_timeout` turns a blocked lock into a failed boot instead of a
 * hang.
 *
 * Two partial indexes keep the encryption sweep's steady-state probe free: they hold only a
 * `document_expiry` still stored as plain JSON, so they are empty once every value is sealed and
 * never list the many rows where the expiry is unknown (`NULL`). Like `0016`'s, they are built in
 * this transaction rather than `CONCURRENTLY`, which TypeORM refuses here (see `0008`).
 *
 * Each build scans its whole table while the ACCESS EXCLUSIVE lock from that table's `ADD COLUMN`
 * is still held. Unlike `0016`, the index cannot go first, because its predicate names the new
 * column. So for the length of the scans every read and every write of `customers` and
 * `onboardings` waits, reads included, not only writes as under a `SHARE` lock. Splitting this into
 * two migrations would not help: every pending migration runs in the same transaction. This is
 * accepted because no deployment holds a large `onboardings` table yet. A deploy over a large one
 * should expect both tables to be unavailable until the migration commits.
 */
export class DocumentExpiry0017 implements MigrationInterface {
  name = '0017_document_expiry_2057270400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('ALTER TABLE customers ADD COLUMN document_expiry JSONB NULL');
    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN document_expiry JSONB NULL');

    await queryRunner.query(`
      CREATE INDEX idx_customers_plaintext_document_expiry
      ON customers (id)
      WHERE NOT (document_expiry ? '__tsh_enc')
    `);
    await queryRunner.query(`
      CREATE INDEX idx_onboardings_plaintext_document_expiry
      ON onboardings (id)
      WHERE NOT (document_expiry ? '__tsh_enc')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP INDEX IF EXISTS idx_onboardings_plaintext_document_expiry');
    await queryRunner.query('DROP INDEX IF EXISTS idx_customers_plaintext_document_expiry');
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN IF EXISTS document_expiry');
    await queryRunner.query('ALTER TABLE customers DROP COLUMN IF EXISTS document_expiry');
  }
}
