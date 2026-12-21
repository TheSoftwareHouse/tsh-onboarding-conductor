import { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES = ['workflows', 'agreements'];

/**
 * Workflow and agreement keys are unique per organisation, not globally: `(organization_id, key)`
 * replaces `key` as the unique constraint, and the composite's leading column makes the
 * single-column `idx_*_organization` indexes redundant. `lock_timeout` turns a blocked lock into
 * a failed boot instead of a hang. `down` refuses when a key now repeats across organisations,
 * because the global constraint cannot hold them.
 */
export class OrganizationScopedKeys0021 implements MigrationInterface {
  name = '0021_organization_scoped_keys_2057615600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    for (const table of TABLES) {
      await queryRunner.query(`ALTER TABLE ${table} DROP CONSTRAINT uq_${table}_key`);
      await queryRunner.query(
        `ALTER TABLE ${table} ADD CONSTRAINT uq_${table}_organization_key UNIQUE (organization_id, key)`,
      );
      await queryRunner.query(`DROP INDEX idx_${table}_organization`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    for (const table of TABLES) {
      const repeated: { key: string }[] = await queryRunner.query(
        `SELECT key FROM ${table} GROUP BY key HAVING COUNT(*) > 1 LIMIT 5`,
      );
      if (repeated.length > 0) {
        throw new Error(
          `Cannot restore globally unique ${table}.key: ${repeated.map((row) => row.key).join(', ')} exist in more than one organisation`,
        );
      }
    }

    for (const table of TABLES) {
      await queryRunner.query(`ALTER TABLE ${table} DROP CONSTRAINT uq_${table}_organization_key`);
      await queryRunner.query(`ALTER TABLE ${table} ADD CONSTRAINT uq_${table}_key UNIQUE (key)`);
      await queryRunner.query(
        `CREATE INDEX idx_${table}_organization ON ${table} (organization_id)`,
      );
    }
  }
}
