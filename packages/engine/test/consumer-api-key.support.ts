import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Pool } from 'pg';
import request from 'supertest';
import { BETTER_AUTH_POOL } from '../src/auth/better-auth/better-auth.tokens';
import { CONSUMER_API_KEY_HEADER } from '../src/auth/consumer-api-key-verifier.port';
import { createOperator, type Operator } from './admin-session.support';

/** The header consumer routes read the key from; re-exported so specs never spell it again. */
export { CONSUMER_API_KEY_HEADER };

/** Every key this helper creates carries this name prefix, so one query can sweep them. */
const KEY_NAME_PREFIX = 'e2e-consumer-';

export interface ConsumerApiKey {
  id: string;
  /** The secret value; shown once at creation, never log it. */
  key: string;
  /** The key's label, which a read of submitted data is audited under. */
  name: string;
  organizationId: string;
}

/**
 * Creates an organization API key over the plugin's HTTP route, as an organization admin would.
 *
 * Start resolves workflows and agreements in the key's organization. A new organization gets the
 * file workflows when it is created, but no agreements: a spec that starts an onboarding with this
 * key must publish the workflow's agreements there first (`ensureAgreementPublishedAs`).
 */
export async function createConsumerApiKey(
  app: INestApplication,
  operator: Operator,
): Promise<ConsumerApiKey> {
  const name = `${KEY_NAME_PREFIX}${randomUUID()}`;
  const response = await request(app.getHttpServer())
    .post('/v1/auth/api-key/create')
    .set('Cookie', operator.cookie)
    .send({
      organizationId: operator.organizationId,
      configId: 'organization',
      name,
    })
    .expect(200);
  const { id, key } = response.body as { id: string; key: string };

  return { id, key, name, organizationId: operator.organizationId as string };
}

/**
 * A key for the default organization, the one admin routes read and write. Specs that start
 * onboardings with consumer routes and then assert through admin routes or the database need the
 * onboarding in that organization; `createOperator` gives every operator an organization of its
 * own, so the operator joins the default one as an admin first.
 */
export async function createDefaultOrganizationApiKey(
  app: INestApplication,
): Promise<ConsumerApiKey> {
  const pool = app.get<Pool>(BETTER_AUTH_POOL);
  const operator = await createOperator(app, { organizationRole: 'admin', twoFactor: true });
  const { rows } = await pool.query<{ id: string }>(
    'SELECT "id" FROM auth."organization" ORDER BY "createdAt", "id" LIMIT 1',
  );
  const defaultOrganizationId = rows[0].id;

  await pool.query(
    'INSERT INTO auth."member" ("id", "organizationId", "userId", "role", "createdAt") VALUES ($1, $2, $3, $4, now())',
    [randomUUID(), defaultOrganizationId, operator.userId, 'admin'],
  );

  return createConsumerApiKey(app, { ...operator, organizationId: defaultOrganizationId });
}

/**
 * Removes the keys `createConsumerApiKey` made. Keys of throwaway organizations go with them;
 * keys of the default organization outlive their operator and need this.
 */
export async function deleteConsumerApiKeys(app: INestApplication): Promise<void> {
  await app
    .get<Pool>(BETTER_AUTH_POOL)
    .query('DELETE FROM auth."apikey" WHERE "name" LIKE $1', [`${KEY_NAME_PREFIX}%`]);
}
