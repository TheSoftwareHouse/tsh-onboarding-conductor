import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Businesses (ADR 0067): a `businesses` table owned by an organization, and the two nullable
 * onboarding columns that link an onboarding to its business and carry the external id it was
 * started with. The table is new and the columns are nullable, so there is nothing to backfill
 * and no table rewrite. Runs in TypeORM's one transaction; `lock_timeout` turns a blocked lock
 * into a failed boot instead of a hang.
 */
export class Businesses0011 implements MigrationInterface {
  name = '0011_businesses_2056752000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE TABLE businesses (
        id UUID NOT NULL,
        organization_id TEXT NOT NULL,
        external_id VARCHAR(255),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT pk_businesses PRIMARY KEY (id)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE businesses
        ADD CONSTRAINT fk_businesses_organization
        FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT
    `);
    await queryRunner.query(
      'CREATE INDEX idx_businesses_organization ON businesses (organization_id)',
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_businesses_organization_external_id
        ON businesses (organization_id, external_id)
        WHERE external_id IS NOT NULL
    `);

    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN business_id UUID');
    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN business_external_id VARCHAR(255)');
    await queryRunner.query(`
      ALTER TABLE onboardings
        ADD CONSTRAINT fk_onboardings_business
        FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE RESTRICT
    `);
    await queryRunner.query('CREATE INDEX idx_onboardings_business ON onboardings (business_id)');
    // Serves the start-time check for an unfinished onboarding that has not created its business yet.
    await queryRunner.query(`
      CREATE INDEX idx_onboardings_organization_business_external_id
        ON onboardings (organization_id, business_external_id)
        WHERE business_id IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_onboardings_organization_business_external_id',
    );
    await queryRunner.query('DROP INDEX IF EXISTS idx_onboardings_business');
    await queryRunner.query(
      'ALTER TABLE onboardings DROP CONSTRAINT IF EXISTS fk_onboardings_business',
    );
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN IF EXISTS business_external_id');
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN IF EXISTS business_id');
    await queryRunner.query('DROP TABLE IF EXISTS businesses');
  }
}
