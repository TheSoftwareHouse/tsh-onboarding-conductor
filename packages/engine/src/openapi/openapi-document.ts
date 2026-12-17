import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { getCompiledWorkflowJsonSchema, getWorkflowJsonSchema } from '@tsh/ddl-schema';
import { CONSUMER_API_KEY_HEADER } from '../auth/consumer-api-key-verifier.port';
import { API_ENUMS } from './api-enums';
import { embedJsonSchemaDocument } from './json-schema-components';
import { toOpenApi31Dialect } from './openapi-dialect';
import {
  ADMIN_SESSION_AUTH,
  CONSUMER_API_KEY_AUTH,
  API_ERROR_SCHEMA,
  API_TAGS,
  JSON_VALUE_SCHEMA,
  NEST_HTTP_ERROR_SCHEMA,
  COMPILED_WORKFLOW_DOCUMENT_SCHEMA,
  OPENAPI_DOCUMENT_PATH,
  WORKFLOW_CONDITION_SCHEMA,
  WORKFLOW_DOCUMENT_SCHEMA,
} from './openapi.constants';

/**
 * 3.1 rather than 3.0 because the authored and compiled workflow schemas are embedded as they are:
 * they use `if`/`then`, `const` and local `$ref`s, which 3.0's schema subset does not carry.
 */
const OPENAPI_VERSION = '3.1.0';

const DESCRIPTION = `
The HTTP surface of the onboarding engine: the service that loads workflow definitions, runs
onboardings against them and drives connectors, provider callbacks and client webhooks.

## Audiences

- **Onboarding flow.** The end customer's own onboarding, driven by the consumer's backend or BFF
  with the organization's API key. Never call it from a browser.
- **Admin.** The operator surface the admin panel is built on. Every operation requires an admin
  session cookie (see *Authentication*).
- **Provider callbacks.** Where a connector's provider posts an asynchronous result, authenticated
  by the HMAC recipe the connector adapter declares.

## Authentication

Onboarding flow operations carry the \`${CONSUMER_API_KEY_AUTH}\` security requirement: the organization's
API key in the \`${CONSUMER_API_KEY_HEADER}\` header. A missing, unknown, revoked or disabled key is answered
with \`401\` \`API_KEY_REQUIRED\`, and another organization's onboarding with the same \`404\` as an unknown
id. With \`ADMIN_AUTH_ENABLED=false\` the key is not checked outside production.

Admin operations carry the \`${ADMIN_SESSION_AUTH}\` security requirement: the httpOnly session
cookie better-auth sets when an operator signs in under \`/v1/auth\`. A missing or expired session is
answered with \`401\` \`ADMIN_SESSION_REQUIRED\`; a session whose platform role and active organization role lack the
permission the route needs with \`403\` \`ADMIN_PERMISSION_MISSING\`; and \`503\` \`AUTH_UNAVAILABLE\` says the
session could not be judged because the auth store was unreachable. Every decision, granted or
refused, is written to the audit log.

## Errors

The engine answers a refusal it owns with \`{ "code", "message" }\`: \`code\` is the stable
identifier a client should branch on, and each operation lists the codes it can return. Some codes
add detail properties; the operation's response description names them. Where the framework answers
instead of the engine, the body is NestJS's own \`{ "statusCode", "message", "error" }\` envelope:
request validation (\`400\`), and a \`500\` on the
submit and provider-callback routes, where a connector adapter can fail with a plain error and there
is no \`code\` to branch on.

## Bodies the workflow decides

Two request bodies have no fixed shape. A submit body follows the current step: read
\`GET /v1/onboardings/{id}/state\` and its \`step.schema\` says exactly what the engine will accept.
A connector's settings body is a map whose keys the connector adapter declares; the read side lists
them. The compile body is a workflow document, and its schema is embedded here in full.

## About this document

Generated from the engine's own route and DTO decorators, and committed beside the code; a test
fails when the two disagree. A running engine serves it at \`GET ${OPENAPI_DOCUMENT_PATH}\`.
`.trim();

const API_ERROR: SchemaObject = {
  type: 'object',
  description:
    "The engine's own error envelope. `code` is the stable identifier a client branches on; " +
    '`message` repeats it. A code that adds detail properties is described on the operation that ' +
    'returns it.',
  required: ['code', 'message'],
  properties: {
    code: { type: 'string' },
    message: { type: 'string' },
  },
  additionalProperties: true,
};

const NEST_HTTP_ERROR: SchemaObject = {
  type: 'object',
  description:
    "NestJS's default error envelope, returned where the framework answers instead of the engine: " +
    'request validation (`400`, `message` lists each violated rule), and a `500` on the submit and provider-callback routes where a ' +
    'connector adapter fails with a plain error rather than a coded refusal.',
  required: ['statusCode', 'message'],
  properties: {
    statusCode: { type: 'integer' },
    message: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
    error: { type: 'string' },
  },
};

const JSON_VALUE: SchemaObject = {
  description: 'Any JSON value: an object, an array, a string, a number, a boolean or null.',
};

const CONDITION_REF = { $ref: `#/components/schemas/${WORKFLOW_CONDITION_SCHEMA}` };
const CONDITION_SCALAR: SchemaObject = {
  oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }, { type: 'null' }],
};

/**
 * The normalized condition, written out by hand: the DDL package validates the raw form with its
 * schema but normalizes into this shape in code, so no derived schema exists to embed.
 */
const WORKFLOW_CONDITION: SchemaObject = {
  description:
    'A condition in normalized form: a combinator over other conditions, a comparison of a score, ' +
    'or a test of a submitted field.',
  oneOf: [
    {
      type: 'object',
      required: ['all'],
      properties: { all: { type: 'array', items: CONDITION_REF } },
    },
    {
      type: 'object',
      required: ['any'],
      properties: { any: { type: 'array', items: CONDITION_REF } },
    },
    { type: 'object', required: ['not'], properties: { not: CONDITION_REF } },
    {
      type: 'object',
      required: ['score', 'gte'],
      properties: { score: { type: 'string' }, gte: { type: 'number' } },
    },
    {
      type: 'object',
      required: ['score', 'gt'],
      properties: { score: { type: 'string' }, gt: { type: 'number' } },
    },
    {
      type: 'object',
      required: ['score', 'lte'],
      properties: { score: { type: 'string' }, lte: { type: 'number' } },
    },
    {
      type: 'object',
      required: ['score', 'lt'],
      properties: { score: { type: 'string' }, lt: { type: 'number' } },
    },
    {
      type: 'object',
      required: ['field', 'equals'],
      properties: { field: { type: 'string' }, equals: CONDITION_SCALAR },
    },
    {
      type: 'object',
      required: ['field', 'in'],
      properties: { field: { type: 'string' }, in: { type: 'array', items: CONDITION_SCALAR } },
    },
    {
      type: 'object',
      required: ['field', 'isSet'],
      properties: { field: { type: 'string' }, isSet: { type: 'boolean' } },
    },
  ],
};

/**
 * Builds the document from the application's route and DTO metadata, then adds what decorators
 * cannot say: the two error envelopes, the workflow schemas the DDL package derives in memory, and
 * the 3.1 spelling of nullable properties. The result is what the engine serves and what the
 * committed `engine.openapi.json` must equal.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const builder = new DocumentBuilder()
    .setOpenAPIVersion(OPENAPI_VERSION)
    .setTitle('TSH Onboarding Conductor Engine API')
    .setDescription(DESCRIPTION)
    .setVersion(readEngineVersion())
    .setLicense('MIT', 'https://opensource.org/licenses/MIT')
    .addCookieAuth(
      'better-auth.session_token',
      {
        type: 'apiKey',
        in: 'cookie',
        description:
          'The better-auth session cookie set by `/v1/auth` sign-in (prefixed `__Secure-` over ' +
          'HTTPS). With `ADMIN_AUTH_ENABLED=false`, a local-only setting the engine refuses in ' +
          'production, the guard is skipped and no session is needed.',
      },
      ADMIN_SESSION_AUTH,
    )
    .addApiKey(
      {
        type: 'apiKey',
        in: 'header',
        name: CONSUMER_API_KEY_HEADER,
        description:
          "An organization API key from Admin → API keys. It is for the consumer's backend or " +
          'BFF, never a browser. With `ADMIN_AUTH_ENABLED=false`, a local-only setting the ' +
          'engine refuses in production, the key is not checked.',
      },
      CONSUMER_API_KEY_AUTH,
    );

  for (const tag of Object.values(API_TAGS)) {
    builder.addTag(tag.name, tag.description);
  }

  // Tags are declared explicitly per route or controller; the scanner's controller-name tags would
  // otherwise add an "Onboardings" group beside the audience-based ones.
  const document = SwaggerModule.createDocument(app, builder.build(), {
    autoTagControllers: false,
  });
  const components = (document.components ??= {});
  const schemas = (components.schemas ??= {});

  schemas[API_ERROR_SCHEMA] = API_ERROR;
  schemas[NEST_HTTP_ERROR_SCHEMA] = NEST_HTTP_ERROR;
  schemas[JSON_VALUE_SCHEMA] = JSON_VALUE;
  for (const apiEnum of API_ENUMS) {
    schemas[apiEnum.enumName] = {
      type: 'string',
      enum: apiEnum.enum,
      description: apiEnum.description,
    };
  }
  schemas[WORKFLOW_CONDITION_SCHEMA] = WORKFLOW_CONDITION;
  embedJsonSchemaDocument(document, WORKFLOW_DOCUMENT_SCHEMA, getWorkflowJsonSchema());
  embedJsonSchemaDocument(
    document,
    COMPILED_WORKFLOW_DOCUMENT_SCHEMA,
    getCompiledWorkflowJsonSchema(),
  );

  return toOpenApi31Dialect(document);
}

/**
 * Serves the JSON at `OPENAPI_DOCUMENT_PATH` and nothing else: no Swagger UI, so the image carries
 * no extra page and the reader-facing documentation site stays the one place the API is browsed.
 */
export function serveOpenApiDocument(app: INestApplication, document: OpenAPIObject): void {
  SwaggerModule.setup('v1/openapi', app, document, {
    ui: false,
    raw: ['json'],
    jsonDocumentUrl: OPENAPI_DOCUMENT_PATH,
  });
}

/**
 * `src/openapi` and `dist/openapi` sit at the same depth below the package root, so one relative
 * path serves ts-node, jest and the built image alike. Read rather than imported: the package
 * manifest lives outside `rootDir`, and the version must be the one the engine ships as.
 */
export function readEngineVersion(): string {
  const manifest = JSON.parse(
    readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { version: string };

  return manifest.version;
}
