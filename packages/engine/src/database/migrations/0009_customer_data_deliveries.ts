import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Customer data deliveries (ADR 0064): one row per acknowledged delivery of a customer's data to
 * the client's system. The table is new, so there is nothing to backfill. Runs in TypeORM's one
 * transaction; `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class CustomerDataDeliveries0009 implements MigrationInterface {
  name = '0009_customer_data_deliveries_2056579200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE TABLE customer_data_deliveries (
        id UUID NOT NULL,
        onboarding_id UUID NOT NULL,
        customer_id UUID NOT NULL,
        organization_id TEXT NOT NULL,
        step_name TEXT NOT NULL,
        connector_id TEXT NOT NULL,
        connector_name TEXT NOT NULL,
        delivered_at TIMESTAMPTZ NOT NULL,
        CONSTRAINT pk_customer_data_deliveries PRIMARY KEY (id)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE customer_data_deliveries
        ADD CONSTRAINT fk_customer_data_deliveries_onboarding
        FOREIGN KEY (onboarding_id) REFERENCES onboardings (id) ON DELETE RESTRICT
    `);
    await queryRunner.query(`
      ALTER TABLE customer_data_deliveries
        ADD CONSTRAINT fk_customer_data_deliveries_customer
        FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT
    `);
    await queryRunner.query(`
      ALTER TABLE customer_data_deliveries
        ADD CONSTRAINT fk_customer_data_deliveries_organization
        FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT
    `);
    await queryRunner.query(`
      CREATE INDEX idx_customer_data_deliveries_customer_delivered_at
        ON customer_data_deliveries (customer_id, delivered_at)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP TABLE IF EXISTS customer_data_deliveries');
  }
}
