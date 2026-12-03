import { randomUUID } from 'node:crypto';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { DataSource, QueryRunner } from 'typeorm';
import { DropAgreementsWorkflowId0007 } from '../src/database/migrations/0007_drop_agreements_workflow_id';
import { startE2eServer } from './e2e-server';

/**
 * Migration 0007 against a real database (ADR 0059). Each case runs its `down` and `up` inside a
 * transaction that is always rolled back, so the shared Compose volume is the same afterwards.
 */
describe('Migration 0007 drop agreements.workflow_id (e2e)', () => {
  let app: NestExpressApplication | undefined;

  const dataSource = (): DataSource => app?.get(DataSource) as DataSource;

  /** Runs `scenario` in a transaction that is rolled back whether it passes or throws. */
  const inRolledBackTransaction = async (
    scenario: (queryRunner: QueryRunner) => Promise<void>,
  ): Promise<void> => {
    const queryRunner = dataSource().createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    try {
      await scenario(queryRunner);
    } finally {
      await queryRunner.rollbackTransaction();
      await queryRunner.release();
    }
  };

  const hasWorkflowIdColumn = async (queryRunner: QueryRunner): Promise<boolean> => {
    const rows = await queryRunner.query(
      `SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'agreements' AND column_name = 'workflow_id'`,
    );
    return rows.length > 0;
  };

  const hasForeignKey = async (queryRunner: QueryRunner): Promise<boolean> => {
    const rows = await queryRunner.query(
      `SELECT 1 FROM pg_constraint WHERE conname = 'fk_agreements_workflow'`,
    );
    return rows.length > 0;
  };

  /** Inserts an agreement family owned by the default organization and returns its id. */
  const insertAgreement = async (queryRunner: QueryRunner): Promise<string> => {
    const id = randomUUID();
    await queryRunner.query(
      `INSERT INTO agreements (id, key, type, organization_id)
       VALUES ($1, $2, 'terms', (SELECT id FROM auth."organization" ORDER BY "createdAt", id LIMIT 1))`,
      [id, `migration-0007-${id}`],
    );
    return id;
  };

  beforeAll(async () => {
    // This suite sends no admin session; admin auth has its own e2e spec.
    process.env.ADMIN_AUTH_ENABLED = 'false';

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication<NestExpressApplication>(undefined, {
      bodyParser: false,
    });
    await startE2eServer(app);
  });

  afterAll(async () => {
    await app?.close();
  });

  it('down restores the nullable column and its foreign key, and up drops both again', async () => {
    await inRolledBackTransaction(async (queryRunner) => {
      const migration = new DropAgreementsWorkflowId0007();
      await insertAgreement(queryRunner);

      await migration.down(queryRunner);

      expect(await hasWorkflowIdColumn(queryRunner)).toBe(true);
      expect(await hasForeignKey(queryRunner)).toBe(true);

      await migration.up(queryRunner);

      expect(await hasWorkflowIdColumn(queryRunner)).toBe(false);
      expect(await hasForeignKey(queryRunner)).toBe(false);
    });
  });

  it('refuses to drop the column while a row holds a workflow_id', async () => {
    await inRolledBackTransaction(async (queryRunner) => {
      const migration = new DropAgreementsWorkflowId0007();
      const agreementId = await insertAgreement(queryRunner);

      await migration.down(queryRunner);
      await queryRunner.query(
        `UPDATE agreements SET workflow_id = (SELECT workflow_id FROM workflows LIMIT 1) WHERE id = $1`,
        [agreementId],
      );

      await expect(migration.up(queryRunner)).rejects.toThrow(
        'agreements.workflow_id holds a value; clear it before dropping the column',
      );
    });
  });
});
