import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { startE2eServer } from './e2e-server';

const WORKFLOW_ID = 'consumer-api-key-auth-off-e2e';

/**
 * With `ADMIN_AUTH_ENABLED=false` no key is checked and an onboarding starts in the default
 * organization. A sibling file of `consumer-api-key.e2e-spec.ts`: the mode is read when
 * `AppModule` is imported, so one file cannot boot both.
 */
describe('Consumer routes with admin auth off (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;
  let onboardingId: string | undefined;

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-consumer-api-key-off-workflows-'));
    const document = {
      id: WORKFLOW_ID,
      version: 1,
      initial: 'collect_name',
      steps: [
        {
          name: 'collect_name',
          type: 'form',
          config: { fields: { fullName: { type: 'text', required: true } } },
          edges: { success: 'finish' },
        },
        { name: 'finish', type: 'terminal', config: { outcome: 'approved' } },
      ],
    };

    writeFileSync(
      path.join(workflowsDir, `${document.id}.workflow.json`),
      JSON.stringify(document),
    );

    process.env.ADMIN_AUTH_ENABLED = 'false';
    process.env.CLIENT_WEBHOOK_BASE_URL = '';
    process.env.WORKFLOWS_USERS_DIR = workflowsDir;

    const { AppModule } = await import('../src/app.module');
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({ bodyParser: false });
    app.useBodyParser('json', { strict: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await startE2eServer(app);
  }, 60000);

  afterAll(async () => {
    if (app) {
      const dataSource = app.get(DataSource);

      if (onboardingId) {
        await dataSource.query('DELETE FROM client_webhook_outbox WHERE onboarding_id = $1', [
          onboardingId,
        ]);
        await dataSource.query('DELETE FROM onboardings WHERE id = $1', [onboardingId]);
      }

      await dataSource.query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('starts an onboarding with no key, in the default organization', async () => {
    const dataSource = app!.get(DataSource);
    const response = await request(app!.getHttpServer())
      .post('/v1/onboardings')
      .send({ workflowId: WORKFLOW_ID })
      .expect(201);

    onboardingId = response.body.onboardingId as string;

    const [onboarding] = await dataSource.query(
      'SELECT organization_id FROM onboardings WHERE id = $1',
      [onboardingId],
    );
    const [defaultOrganization] = await dataSource.query(
      'SELECT "id" FROM auth."organization" ORDER BY "createdAt", "id" LIMIT 1',
    );

    expect(onboarding.organization_id).toBe(defaultOrganization.id);
  });
});
