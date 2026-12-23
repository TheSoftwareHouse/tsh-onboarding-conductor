/**
 * Names the OpenAPI document and the decorators that feed it share. Kept apart from the builder so
 * a controller or a decorator can name a tag or a component without pulling the document builder,
 * and the DDL package it embeds, into its own import graph.
 */
import { CONSUMER_API_KEY_HEADER } from '../auth/consumer-api-key-verifier.port';

/**
 * Where the running engine serves the document. Under `/v1` deliberately: the admin panel's SPA
 * fallback answers every path outside that prefix with `index.html`.
 */
export const OPENAPI_DOCUMENT_PATH = '/v1/openapi.json';

/** The cookie scheme every admin operation references; `buildOpenApiDocument` registers it. */
export const ADMIN_SESSION_AUTH = 'adminSession';

/** The header scheme every consumer operation of the onboarding flow references. */
export const CONSUMER_API_KEY_AUTH = 'consumerApiKey';

/** Components decorators reference by `$ref`; `buildOpenApiDocument` fills each of them in. */
export const API_ERROR_SCHEMA = 'ApiError';
export const NEST_HTTP_ERROR_SCHEMA = 'NestHttpError';
export const WORKFLOW_DOCUMENT_SCHEMA = 'WorkflowDocument';
export const COMPILED_WORKFLOW_DOCUMENT_SCHEMA = 'CompiledWorkflowDocument';

export function schemaRef(name: string): string {
  return `#/components/schemas/${name}`;
}

export type ApiTag = Readonly<{ name: string; description: string }>;

/**
 * One tag per audience and resource. The reader-facing documentation groups operations by tag, so
 * the split states who calls a route and under what credential before any single operation does.
 */
export const API_TAGS = {
  health: {
    name: 'Health',
    description: 'Liveness for orchestration and load balancers. Unauthenticated.',
  },
  onboardingFlow: {
    name: 'Onboarding flow',
    description:
      "The end customer's own onboarding: start it, read the step to render, submit that step's " +
      'data, upload the documents a step asks for and accept an agreement version it owes. These ' +
      "routes are for the consumer's backend or BFF, never a browser: send the organization's " +
      `API key in \`${CONSUMER_API_KEY_HEADER}\`. An onboarding is reachable only with the key ` +
      'of its organization. ' +
      'With `ADMIN_AUTH_ENABLED=false` the key is not checked outside production.',
  },
  notifications: {
    name: 'Notifications',
    description:
      "The organization's undelivered notifications, the ones the Conductor gave up delivering: " +
      "list them and resend one. These routes are for the consumer's backend, never a browser: " +
      `send the organization's API key in \`${CONSUMER_API_KEY_HEADER}\`. A notification is ` +
      'reachable only with the key of its organization. ' +
      'With `ADMIN_AUTH_ENABLED=false` the key is not checked outside production.',
  },
  manualReview: {
    name: 'Admin: manual review',
    description:
      "An operator's decision on an onboarding waiting in `awaiting_manual_review`. Behind the " +
      'same session guard as the admin routes: the decision is an operator action, not part of the ' +
      "end customer's flow.",
  },
  providerCallbacks: {
    name: 'Provider callbacks',
    description:
      'Asynchronous results a provider posts back after a connector step. Authenticated by the ' +
      'HMAC recipe the connector adapter declares (header names, digest, encoding, timestamp ' +
      'tolerance), verified over the raw body before anything else happens to the request.',
  },
  adminOnboardings: {
    name: 'Admin: onboardings',
    description:
      'Operator reads over every onboarding: the paginated list, one record, the states it moved ' +
      'through and the agreements it holds, plus the one write that links a published agreement ' +
      'version to it. Requires an operator session.',
  },
  adminAgreements: {
    name: 'Admin: agreements',
    description:
      'The published versions of every agreement family: publish the next version of one, which ' +
      'links it as pending to every onboarding now behind, and list what has been published. ' +
      'Requires an operator session.',
  },
  adminCustomers: {
    name: 'Admin: customers',
    description:
      "The organization's customers: read one, find one by its external ID, and set, change or " +
      "clear that ID. Changing it also rewrites the copy on the customer's unfinished " +
      'onboardings. Requires an operator session.',
  },
  adminOrganizationSettings: {
    name: 'Admin: organization settings',
    description:
      "The organization's settings: read them, change what a send-customer-data step keeps by " +
      'default, and set or clear the general notification address that receives events no ' +
      'workflow triggered. Requires an operator session.',
  },
  adminSigningSecret: {
    name: 'Admin: signing secret',
    description:
      "The secret that signs the organization's outbound notifications: read its metadata, " +
      'reveal its value and rotate it. Revealing and rotating are audited. Requires an ' +
      'operator session.',
  },
  adminNotifications: {
    name: 'Admin: notifications',
    description:
      'The notifications the Conductor gave up delivering: list them, resend one and resend ' +
      'all. Each attempt is audited. Requires an operator session.',
  },
  adminBusinesses: {
    name: 'Admin: businesses',
    description:
      "The organization's businesses: the page of them, one by id, and the onboardings of a " +
      'business. Read only: a business is created by an onboarding. Requires an operator session.',
  },
  adminWorkflows: {
    name: 'Admin: workflows',
    description:
      'The workflow catalogue as a reader sees it, a dry compile of a document that stores ' +
      "nothing, and the write that binds a step's connector slot to another adapter. Requires " +
      'an operator session.',
  },
  adminStepTypes: {
    name: 'Admin: step types',
    description:
      'The step palette a workflow builder offers and the JSON Schema an authored workflow ' +
      'document must satisfy. Requires an operator session.',
  },
  adminConnectors: {
    name: 'Admin: connectors',
    description:
      'Operator-provided connector settings, including credentials. A secret value never leaves ' +
      'the engine: the read side reports that a secret is set, not what it is. Requires an ' +
      'operator session.',
  },
  adminSession: {
    name: 'Admin: session',
    description:
      "The signed-in operator's own identity and permissions. Needs a valid operator session and " +
      'no permission.',
  },
  adminAudit: {
    name: 'Admin: audit',
    description: 'The paginated audit log with its filters. Requires an operator session.',
  },
  adminEncryption: {
    name: 'Admin: encryption',
    description:
      'Mandatory encryption of `onboardings.context` and `audit_log` payloads: the key history ' +
      'with derived sweep progress, the rotation schedule, and the writes that rotate the key or ' +
      're-encrypt every row onto it. ' +
      'A response never carries key material. Requires an operator session.',
  },
} as const satisfies Record<string, ApiTag>;

/** Any JSON value; used where a step field's persisted value is echoed back. */
export const JSON_VALUE_SCHEMA = 'JsonValue';
/** A workflow condition in its normalized form, as the admin read surface and the state endpoint expose it. */
export const WORKFLOW_CONDITION_SCHEMA = 'WorkflowCondition';
