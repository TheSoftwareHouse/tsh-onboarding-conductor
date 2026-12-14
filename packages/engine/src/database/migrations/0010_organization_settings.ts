import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Organization settings (ADR 0065): one new, empty table holding what the Conductor keeps after a
 * send-customer-data step. No rows are inserted: an organization without a row reads as `full`.
 * The table is new, so there is nothing to backfill and no table rewrite. Runs in TypeORM's one
 * transaction; `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class OrganizationSettings0010 implements MigrationInterface {
  name = '0010_organization_settings_2056665600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE TABLE organization_settings (
        organization_id TEXT NOT NULL,
        local_record TEXT NOT NULL DEFAULT 'full',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT pk_organization_settings PRIMARY KEY (organization_id),
        CONSTRAINT chk_organization_settings_local_record CHECK (local_record IN ('full', 'essentials'))
      )
    `);
    await queryRunner.query(`
      ALTER TABLE organization_settings
        ADD CONSTRAINT fk_organization_settings_organization
        FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP TABLE IF EXISTS organization_settings');
  }
}
