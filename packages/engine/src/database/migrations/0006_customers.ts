import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Customers (ADR 0057): a `customers` table owned by an organization, and the two nullable
 * onboarding columns that link an onboarding to its customer and carry the external id it was
 * started with. The table is new and the columns are nullable, so there is nothing to backfill
 * and no table rewrite. Runs in TypeORM's one transaction; `lock_timeout` turns a blocked lock
 * into a failed boot instead of a hang.
 */
export class Customers0006 implements MigrationInterface {
  name = '0006_customers_2056320000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE TABLE customers (
        id UUID NOT NULL,
        organization_id TEXT NOT NULL,
        external_id VARCHAR(255),
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT pk_customers PRIMARY KEY (id)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE customers
        ADD CONSTRAINT fk_customers_organization
        FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT
    `);
    await queryRunner.query(
      'CREATE INDEX idx_customers_organization ON customers (organization_id)',
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_customers_organization_external_id
        ON customers (organization_id, external_id)
        WHERE external_id IS NOT NULL
    `);

    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN customer_id UUID');
    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN customer_external_id VARCHAR(255)');
    await queryRunner.query(`
      ALTER TABLE onboardings
        ADD CONSTRAINT fk_onboardings_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT
    `);
    await queryRunner.query('CREATE INDEX idx_onboardings_customer ON onboardings (customer_id)');
    // Serves the start-time check for an unfinished onboarding that has not created its customer yet.
    await queryRunner.query(`
      CREATE INDEX idx_onboardings_organization_customer_external_id
        ON onboardings (organization_id, customer_external_id)
        WHERE customer_id IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_onboardings_organization_customer_external_id',
    );
    await queryRunner.query('DROP INDEX IF EXISTS idx_onboardings_customer');
    await queryRunner.query(
      'ALTER TABLE onboardings DROP CONSTRAINT IF EXISTS fk_onboardings_customer',
    );
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN IF EXISTS customer_external_id');
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN IF EXISTS customer_id');
    await queryRunner.query('DROP TABLE IF EXISTS customers');
  }
}
