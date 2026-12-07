import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Drops `agreements.workflow_id` and `fk_agreements_workflow`: agreements are organization-wide and
 * a workflow references one by `key` (ADR 0059). The column was null on every row; the guard fails
 * the migration rather than discard a value written by hand. Runs in TypeORM's one transaction;
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class DropAgreementsWorkflowId0007 implements MigrationInterface {
  name = '0007_drop_agreements_workflow_id_2056406400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    // Held from the guard to the drop, so no write can land between them.
    await queryRunner.query('LOCK TABLE agreements IN ACCESS EXCLUSIVE MODE');

    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM agreements WHERE workflow_id IS NOT NULL) THEN
          RAISE EXCEPTION 'agreements.workflow_id holds a value; clear it before dropping the column';
        END IF;
      END $$
    `);
    await queryRunner.query('ALTER TABLE agreements DROP CONSTRAINT fk_agreements_workflow');
    await queryRunner.query('ALTER TABLE agreements DROP COLUMN workflow_id');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('ALTER TABLE agreements ADD COLUMN workflow_id UUID');
    await queryRunner.query(`
      ALTER TABLE agreements
        ADD CONSTRAINT fk_agreements_workflow
        FOREIGN KEY (workflow_id) REFERENCES workflows (workflow_id) ON DELETE SET NULL
    `);
  }
}
