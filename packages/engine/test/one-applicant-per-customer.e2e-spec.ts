import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import {
  KYC_CUSTOMER_VERIFICATION_IN_PROGRESS,
  KYC_OUTCOME_FIELD,
} from '../src/connectors/adapters/built-in/kyc/kyc-contract';
import { MockAsyncCallbackConnector } from '../src/connectors/adapters/fixtures/mock-async-callback.connector';
import {
  ConnectorExecutionMetadataFlag,
  ConnectorExecutionResult,
} from '../src/connectors/ports/connector-execution-result';
import { AwaitingCallbackConnectorResolver } from '../src/connectors/resolvers/awaiting-callback-connector.resolver';
import { CustomerEntity } from '../src/customers/entity/customer.entity';
import { OnboardingEntity } from '../src/onboardings/entity/onboarding.entity';
import { startE2eServer } from './e2e-server';

const WORKFLOW_ID = 'one-applicant-per-customer-e2e';
const CONNECTOR_ID = 'mock_async_callback';
const OTHER_CONNECTOR_ID = 'mock_async_callback_2';
const INDEX_NAME = 'idx_onboardings_pending_connector_reference';
// Long enough that, without the customer lock, both submits would pass the check before either parks.
const SLOW_PROVIDER_MS = 1_000;
const REFUSED_FIELD = 'document';

const workflow = {
  id: WORKFLOW_ID,
  version: 1,
  initial: 'await_provider',
  steps: [
    {
      name: 'await_provider',
      type: 'custom',
      config: {
        status: 'awaiting_user',
        data: {},
        connectors: [
          {
            name: CONNECTOR_ID,
            id: CONNECTOR_ID,
            type: 'custom',
            order: 1,
            async: true,
            fieldMapping: {},
          },
        ],
        transitions: [{ status: 'success', target: 'verify_identity' }],
      },
    },
    // A retry verdict blocks only while its onboarding can still reach a KYC step.
    {
      name: 'verify_identity',
      type: 'custom',
      config: {
        status: 'awaiting_user',
        data: {},
        connectors: [
          { name: 'mock_kyc_1', id: 'mock_kyc_1', type: 'kyc', order: 1, fieldMapping: {} },
        ],
        transitions: [{ status: 'success', target: 'done' }],
      },
    },
    { name: 'done', type: 'custom', config: { status: 'approved', data: {}, transitions: [] } },
  ],
};

type Seed = {
  customerId?: string;
  connectorId?: string;
  providerReference?: string;
  context?: Record<string, unknown>;
  finished?: boolean;
};

describe('one applicant per customer: correlation and open verification (e2e)', () => {
  let app: NestExpressApplication | undefined;
  let workflowsDir: string;

  const createdOnboardingIds = new Set<string>();
  // The volume is shared, so each run tags what it creates and removes exactly that.
  const runTag = randomUUID().slice(0, 8);
  const externalIds: string[] = [];

  const getApp = (): NestExpressApplication => {
    if (!app) {
      throw new Error('Test app not initialized');
    }

    return app;
  };

  const resolver = () => getApp().get(AwaitingCallbackConnectorResolver);
  const dataSource = () => getApp().get(DataSource);

  const newReference = (label: string): string => `e2e-${runTag}-${label}`;

  const createCustomer = async (label: string): Promise<CustomerEntity> => {
    const externalId = newReference(label);
    const [{ organization_id: organizationId }] = (await dataSource().query(
      'SELECT organization_id FROM onboardings WHERE id = $1',
      [await startOnboarding()],
    )) as Array<{ organization_id: string }>;

    externalIds.push(externalId);

    return dataSource()
      .getRepository(CustomerEntity)
      .save({ id: randomUUID(), organizationId, externalId });
  };

  const startOnboarding = async (): Promise<string> => {
    const response = await request(getApp().getHttpServer())
      .post('/v1/onboardings')
      .send({ workflowId: WORKFLOW_ID })
      .expect(201);
    const onboardingId = response.body.onboardingId as string;

    createdOnboardingIds.add(onboardingId);

    return onboardingId;
  };

  /** Starts a real onboarding, then writes the park, customer and context through the entity. */
  const seedOnboarding = async (seed: Seed): Promise<string> => {
    const onboardingId = await startOnboarding();
    const repository = dataSource().getRepository(OnboardingEntity);
    const onboarding = await repository.findOneByOrFail({ id: onboardingId });

    onboarding.customerId = seed.customerId ?? null;
    onboarding.context = seed.context ?? {};
    onboarding.pendingConnector = seed.providerReference
      ? {
          connectorName: seed.connectorId ?? CONNECTOR_ID,
          connectorId: seed.connectorId ?? CONNECTOR_ID,
          connectorOrder: 1,
          providerReference: seed.providerReference,
        }
      : null;

    if (seed.finished) {
      onboarding.status = 'approved';
      onboarding.completedAt = new Date();
      onboarding.currentStep = null;
    }

    await repository.save(onboarding);

    return onboardingId;
  };

  beforeAll(async () => {
    workflowsDir = mkdtempSync(path.join(tmpdir(), 'engine-one-applicant-workflows-'));
    writeFileSync(
      path.join(workflowsDir, `${WORKFLOW_ID}.workflow.json`),
      JSON.stringify(workflow),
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
  });

  afterAll(async () => {
    if (app) {
      const connection = app.get(DataSource);

      if (createdOnboardingIds.size > 0) {
        const ids = Array.from(createdOnboardingIds);

        await connection.query(
          'DELETE FROM client_webhook_outbox WHERE onboarding_id = ANY($1::uuid[])',
          [ids],
        );
        await connection.query('DELETE FROM onboardings WHERE id = ANY($1::uuid[])', [ids]);
      }

      if (externalIds.length > 0) {
        await connection.query('DELETE FROM customers WHERE external_id = ANY($1::text[])', [
          externalIds,
        ]);
      }

      await connection.query('DELETE FROM workflows WHERE key = $1', [WORKFLOW_ID]);
    }

    await app?.close();

    if (workflowsDir) {
      rmSync(workflowsDir, { recursive: true, force: true });
    }
  });

  it('finds the parked onboarding by its provider reference, and not a finished one (a)', async () => {
    const parkedReference = newReference('parked');
    const finishedReference = newReference('finished');
    const parkedId = await seedOnboarding({ providerReference: parkedReference });

    await seedOnboarding({ providerReference: finishedReference, finished: true });

    const found = await resolver().findConnectorByReference({
      connectorId: CONNECTOR_ID,
      providerReference: parkedReference,
    });

    expect(found?.onboarding.id).toBe(parkedId);
    expect(found?.connectorOrder).toBe(1);
    expect(found?.pendingConnector.providerReference).toBe(parkedReference);

    await expect(
      resolver().findConnectorByReference({
        connectorId: CONNECTOR_ID,
        providerReference: finishedReference,
      }),
    ).resolves.toBeUndefined();
    await expect(
      resolver().findConnectorByReference({
        connectorId: OTHER_CONNECTOR_ID,
        providerReference: parkedReference,
      }),
    ).resolves.toBeUndefined();
  });

  it("reports an open verification for the customer's other park or retry only (b)", async () => {
    const customer = await createCustomer('open');
    const otherCustomer = await createCustomer('other');
    const self = await seedOnboarding({
      customerId: customer.id,
      providerReference: newReference('self'),
    });
    const query = (excludeOnboardingId: string, customerId = customer.id) =>
      resolver().hasOpenVerification({
        customerId,
        connectorId: CONNECTOR_ID,
        excludeOnboardingId,
      });

    // Only the onboarding itself: nothing else holds a verification.
    await expect(query(self)).resolves.toBe(false);

    // Another connector's park, another customer's park and a finished one do not count.
    await seedOnboarding({
      customerId: customer.id,
      connectorId: OTHER_CONNECTOR_ID,
      providerReference: newReference('other-connector'),
    });
    await seedOnboarding({
      customerId: otherCustomer.id,
      providerReference: newReference('other-customer'),
    });
    await seedOnboarding({
      customerId: customer.id,
      providerReference: newReference('finished-park'),
      finished: true,
    });
    await seedOnboarding({
      customerId: customer.id,
      context: { [KYC_OUTCOME_FIELD]: 'retry' },
      finished: true,
    });

    await expect(query(self)).resolves.toBe(false);

    // Another park of the customer on the same connector counts.
    await seedOnboarding({
      customerId: customer.id,
      providerReference: newReference('same-connector'),
    });

    await expect(query(self)).resolves.toBe(true);
  });

  it('reports an open verification for a retry verdict that holds no park (b)', async () => {
    const customer = await createCustomer('retry');
    const self = await seedOnboarding({ customerId: customer.id });

    await seedOnboarding({ customerId: customer.id, context: { [KYC_OUTCOME_FIELD]: 'retry' } });

    await expect(
      resolver().hasOpenVerification({
        customerId: customer.id,
        connectorId: CONNECTOR_ID,
        excludeOnboardingId: self,
      }),
    ).resolves.toBe(true);
  });

  it('resolves a legacy park, whose reference is an applicant ID, through that reference (c)', async () => {
    const applicantId = `applicant-${runTag}`;
    const onboardingId = await seedOnboarding({ providerReference: applicantId });

    const found = await resolver().findConnectorByReference({
      connectorId: CONNECTOR_ID,
      providerReference: applicantId,
    });

    expect(found?.onboarding.id).toBe(onboardingId);
    expect(found?.pendingConnector.providerReference).toBe(applicantId);
  });

  it('parks only one of two simultaneous submits of one customer (e)', async () => {
    const customer = await createCustomer('race');
    const onboardingIds = [
      await seedOnboarding({ customerId: customer.id }),
      await seedOnboarding({ customerId: customer.id }),
    ];
    const connector = getApp().get(MockAsyncCallbackConnector);
    const execute = connector.execute.bind(connector) as typeof connector.execute;
    // Does what KycConnector.execute does before the provider call (its refusal is unit-tested),
    // then a slow provider: the check must see the other submit's park, so the second submit has
    // to wait for the first one's transaction to commit.
    const executeSpy = jest.spyOn(connector, 'execute').mockImplementation(async (input) => {
      const open = await resolver().hasOpenVerification({
        customerId: customer.id,
        connectorId: CONNECTOR_ID,
        excludeOnboardingId: input.execution.onboardingId,
      });

      if (open) {
        return ConnectorExecutionResult.invalidData(
          { [REFUSED_FIELD]: [KYC_CUSTOMER_VERIFICATION_IN_PROGRESS] },
          { [ConnectorExecutionMetadataFlag.RETRYABLE_INVALID_DATA]: true },
        );
      }

      await new Promise((resolve) => setTimeout(resolve, SLOW_PROVIDER_MS));

      return execute(input);
    });

    try {
      const responses = await Promise.all(
        onboardingIds.map((onboardingId) =>
          request(getApp().getHttpServer()).post(`/v1/onboardings/${onboardingId}/submit`).send({}),
        ),
      );
      const refused = responses.filter((response) => response.status === 400);

      expect(responses.map((response) => response.status).sort()).toEqual([201, 400]);
      expect(refused[0].body).toEqual({
        code: 'INVALID_STEP_DATA',
        message: 'INVALID_STEP_DATA',
        errors: { [REFUSED_FIELD]: [KYC_CUSTOMER_VERIFICATION_IN_PROGRESS] },
      });

      const parked: Array<{ id: string }> = await dataSource().query(
        'SELECT id FROM onboardings WHERE id = ANY($1::uuid[]) AND pending_connector IS NOT NULL',
        [onboardingIds],
      );

      expect(parked).toHaveLength(1);
    } finally {
      executeSpy.mockRestore();
    }
  });

  it('created the partial index on the park reference (d)', async () => {
    const rows: Array<{ indexdef: string }> = await dataSource().query(
      `SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'onboardings' AND indexname = $1`,
      [INDEX_NAME],
    );

    expect(rows).toHaveLength(1);
    expect(rows[0].indexdef).toContain("(pending_connector ->> 'connectorId'::text)");
    expect(rows[0].indexdef).toContain("(pending_connector ->> 'providerReference'::text)");
    expect(rows[0].indexdef).toContain('WHERE (pending_connector IS NOT NULL)');

    const migrations: Array<{ name: string }> = await dataSource().query(
      'SELECT name FROM migrations WHERE name = $1',
      ['0008_index_onboardings_pending_connector_reference_2056492800000'],
    );

    expect(migrations).toHaveLength(1);
  });
});
