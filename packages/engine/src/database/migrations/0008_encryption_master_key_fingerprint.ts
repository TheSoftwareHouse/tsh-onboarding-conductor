import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds `encryption_keys.kek_fingerprint`, the fingerprint of the master key a key row was wrapped
 * under, and a partial index over the `audit_log` rows whose metadata is not yet encrypted, which
 * the boot-time sweep reads. Runs in TypeORM's one transaction (`migrationsTransactionMode` is
 * left at `all`), so the index cannot be built `CONCURRENTLY`: its `SHARE` lock blocks audit
 * inserts while it builds, accepted because no deployment holds a large `audit_log` yet. The
 * index goes first so the `ACCESS EXCLUSIVE` lock on the few-row `encryption_keys` is held only
 * until commit, not through the build. `lock_timeout` turns a blocked lock into a failed boot.
 */
export class EncryptionMasterKeyFingerprint0008 implements MigrationInterface {
  name = '0008_encryption_master_key_fingerprint_2056492800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE INDEX idx_audit_log_plaintext_payload
      ON audit_log (id)
      WHERE NOT (metadata ? '__tsh_enc')
    `);
    await queryRunner.query(
      'ALTER TABLE encryption_keys ADD COLUMN kek_fingerprint VARCHAR(32) NULL',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP INDEX idx_audit_log_plaintext_payload');
    await queryRunner.query('ALTER TABLE encryption_keys DROP COLUMN kek_fingerprint');
  }
}
