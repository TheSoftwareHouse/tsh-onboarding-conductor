# @tsh/engine

The orchestrator: a NestJS + TypeORM service that loads workflow definitions, runs
onboardings against them, and drives connectors, webhooks and email. All business
logic lives here — `packages/admin-panel` only reads from it over HTTP.

This package also ships and serves that panel. `Dockerfile` builds it in the same
`build` stage as the engine and carries its `dist/` into the runtime stage, and
`src/admin-panel/admin-panel-static.ts` serves it from this service's own origin,
including the `/config.js` it renders from `ConfigService`. See
`docs/decisions/0004-admin-panel-served-by-the-engine.md`.

`docs/IMPLEMENTATION.md` (repo root) is the as-built spec for this package's runtime
behaviour — DDL evaluation, connectors, webhook outbox, audit log, persistence. Read
it before changing any of those areas; this file only orients within the package.

## Architecture

- Features are vertical modules under `src/<feature>/`. The primary roles —
  `<feature>.controller.ts`, `<feature>.module.ts`, `<feature>.service.ts`,
  `<feature>.repository.ts` and their co-located `*.spec.ts` — stay at the feature
  root.
- Add a service only when business logic belongs outside the controller.
- Supporting artifacts go in intent-revealing subdirectories of the feature: `dto`,
  `entity`, `errors`, `domain`, `transport`, `testing`. Do not create per-role nested
  roots.
- Framework-independent domain logic must not import Nest decorators or depend on
  HTTP/transport concerns.
- Keep types local to the owning module or class until real reuse establishes a
  boundary. Do not create shared type modules preemptively.
- Admin routes are marked `@AdminRoute({ resource, action }, …)` (`src/auth/admin-route.decorator.ts`; every permission named is required),
  never a bare `@UseGuards(AdminSessionGuard)`: the decorator applies the guard, stores the permission
  and writes its contract into the OpenAPI document, so the three cannot disagree. A new admin route
  names a permission from `ADMIN_PERMISSION_STATEMENTS` (`src/auth/domain/admin-permissions.ts`); a
  new resource or action is added there, which is also the organization plugin's access control.
  There is no global auth guard: the consumer routes — the nine onboarding-flow routes (the five that run an onboarding and the four reads of its result, its documents and the provider's verification detail and images) and the two that list and resend the organization's undelivered notifications — are marked `@ConsumerRoute()` (organization API key in `x-api-key`; `@ConsumerOrganization()` yields the key's organization, `@ConsumerKey()` the whole key), while webhooks and health stay open.
- **ESM loader rule.** `better-auth` is ESM-only and this package emits CommonJS, so only
  `src/auth/better-auth/load-better-auth.ts` names the `better-auth` specifier, through a dynamic
  `import()` hidden from the TypeScript emitter. Take runtime exports from `loadBetterAuth()` and
  types through that file; never `import` the library elsewhere, and never import it in a unit
  spec — mock `ADMIN_SESSION_VERIFIER` instead. `load-better-auth.spec.ts` fails on a second
  module naming it.
- better-auth's tables live in the Postgres schema `auth`, created by migration
  `0003_better_auth_schema.ts` and never by `better-auth migrate`. They have no entities, except the
  read-only `OrganizationEntity` over `auth."organization"` (ADR 0054); a change to them is a new
  TypeORM migration.
- Every route and DTO carries `@nestjs/swagger` metadata, and response shapes are decorated
  classes under `dto/` (domain types stay plain; the DTO mirrors them). `.claude/rules/api-docs.md`
  states the conventions; `src/openapi/openapi-document.spec.ts` holds the committed
  `packages/shared/openapi/engine.openapi.json` equal to the code. `pnpm openapi:generate` also
  archives the previous document under `packages/shared/openapi/versions/<major.minor>/` the first
  time it runs after this package's version moved to a new minor or major, and never rewrites an
  archive (`docs/decisions/0045-versioned-openapi-documents.md`).
- REST routes carry a version prefix: `@Controller('v1/onboardings')`. This is now
  load-bearing, not just tidy: the engine serves the admin panel at every path outside
  `/v1`, so a controller mounted without the prefix is answered with the panel's
  `index.html` and a 200 instead of reaching its handler.
- Cross-package imports use the `@tsh/shared`, `@tsh/ddl-schema` and `@tsh/openapi`
  path aliases from `tsconfig.base.json`, never relative paths across packages.

## Configuration

- All env-driven configuration is declared as fields on the single `AppConfig` class
  in `src/config/app.config.ts`, constrained with `class-validator` decorators and
  enums such as `AppMode` and `StorageDriver`.
- New config is validated through the existing `validateConfig()`
  (`plainToInstance` + `validateSync`), wired via
  `ConfigModule.forRoot({ validate: validateConfig })`. Validation failures throw at
  startup — configuration fails fast, never silently.
- Never read `process.env` directly in feature code.
- For values the app cannot run without, use `ConfigService.getOrThrow<T>('VAR')`.
  Never `get()` with a silent fallback.
- `main.ts` registers a global `ValidationPipe({ whitelist: true, transform: true })`,
  so request DTOs are validated and transformed automatically. Define DTOs with
  `class-validator` / `class-transformer` decorators rather than validating by hand.

## Error contracts

One global filter exists: `ApiFailureAuditFilter`
(`src/audit/api-failure-audit.filter.ts`), registered as `APP_FILTER` in
`AuditModule`. It exists **only to write an audit row** for non-success responses —
it extends `BaseExceptionFilter` and delegates all serialization to
`super.catch(...)`. It **must not change any response** (body, status or header,
including in future edits to it); Nest's default HTTP exception handling still
governs what callers receive. The global `ValidationPipe` (`main.ts`) now takes an
`exceptionFactory` producing `ValidationFailedException`, which reproduces Nest's
default 400 body byte-for-byte while exposing constraint keys for the audit row, so
DTO rejections still look identical to callers.

Errors are two-tier, and the filename says which tier a class belongs to.

- `<feature>/errors/*.exception.ts` — client-facing. Extends the Nest HTTP exception
  subclass carrying the correct semantic status (`NotFoundException`,
  `ConflictException`, `BadRequestException`, `GoneException`,
  `UnauthorizedException`, `InternalServerErrorException`).
- `<feature>/errors/*.error.ts` — internal domain errors. Extends plain `Error` and
  sets `this.name`. These are not thrown across the HTTP boundary unmapped.

Each exception owns a fixed `{ code, message }` payload in its own constructor, so
call sites throw the class instead of repeating the literal, and a `static apiDescription` —
the one line the OpenAPI document prints beside the code:

```ts
export class OnboardingNotFoundException extends NotFoundException {
  static readonly apiDescription = 'No onboarding has this id.';

  constructor() {
    super({
      code: 'ONBOARDING_NOT_FOUND',
      message: 'ONBOARDING_NOT_FOUND',
    });
  }
}
```

Do not introduce a global error enum or map as the public error contract.

## Database migrations (`src/database/migrations/`)

- The whole schema is one migration, `0001_initial_schema.ts`: the incremental history was
  folded into it before anything was deployed. A new migration continues the sequence as
  `0002_description.ts` — a numeric prefix and a snake-case stem; never renumber.
- The class name is PascalCase ending in the sequence number: `AddOnboardingsNotes0002`.
- The instance `name` is `<filename_stem>_<13-digit-timestamp>`. TypeORM parses the
  final 13 characters as a timestamp and runs migrations in that order, so the name must
  end in exactly 13 digits, greater than the previous migration's (`0001`'s is
  `1735689600000`).

```ts
export class AddOnboardingsNotes0002 implements MigrationInterface {
  name = '0002_add_onboardings_notes_1767225600000';
}
```

Raw SQL literals are acceptable here — migrations are a snapshot of the schema at a
point in time and must not depend on constants that later change.

A new table's `CREATE TABLE` body must never carry a `FOREIGN KEY` clause. Declare the
relation on the entity first — a `@ManyToOne`/`@JoinColumn` pair carrying `onDelete`
and `foreignKeyConstraintName`, or `createForeignKeyConstraints: false` for a
deliberately unenforced reference — then have the migration add the constraint with a
standalone `ALTER TABLE … ADD CONSTRAINT`, its name and `ON DELETE` action matching the
decorator exactly. See decision record
[0027](../../docs/decisions/0027-relations-declared-on-entities.md) and
`test/foreign-keys.e2e-spec.ts`, which fails if the two ever disagree.

## Package-specific pitfalls

- The engine imports `@tsh/ddl-schema` from its built `dist`, not from source, so a
  stale or missing `ddl-schema` build produces confusing type errors that look like
  they belong to the engine. `test:e2e` runs `pnpm --filter @tsh/ddl-schema build`
  first for that reason. `typecheck` deliberately does not: under `pnpm typecheck`,
  `@tsh/ddl-schema`'s own `typecheck` script is its build and `pnpm -r` runs it before
  any dependent's, so a build inside the engine's script could only race the other
  packages that typecheck against the same `dist` — `rm -rf dist` under a running
  `tsc` is the "Cannot find module '@tsh/ddl-schema'" failure. Run `pnpm typecheck`
  from the root, or build `@tsh/ddl-schema` before typechecking the engine alone.
- `packages/engine/docs/*.md` holds deep-dive references for specific subsystems
  (audit log contract, connector callback signatures, the generic HTTP connector,
  step data validation) — narrower than `docs/IMPLEMENTATION.md` and worth reading
  before touching those specific areas.
- `test/*.e2e-spec.ts` boots the real `AppModule` against the Docker stack; it needs
  `pnpm test:e2e` (via the root script), never a direct `jest` invocation.
- The e2e suites run against a Compose volume that outlives them, so a suite that
  changes the schema has to leave assertions that read it still true on the next run,
  and `onboardings.e2e-spec.ts`'s schema-shape assertion compares columns by name
  (`byColumnName`) rather than pinning `ordinal_position`, which a volume's history can
  reorder. A volume created by the earlier, incremental migration set cannot boot this
  branch at all — its `migrations` table lists the old names, so the engine runs
  `0001_initial_schema` against tables that already exist and exits; `pnpm stack:reset`
  once, or run under another `COMPOSE_PROJECT_NAME`.
- A workflow document is a list of typed steps, in specs too. A spec that states a
  rule of the compiled form may still write untyped steps and load them through
  `src/workflows/testing/untyped-steps.helper.ts` (`normalizeUntypedSteps`); a spec
  that writes JSON into a temporary `WORKFLOWS_USERS_DIR` writes typed steps.
- A file under `src/database/migrations/` may export only its migration class —
  TypeORM instantiates every export the glob finds — so a migration's spec sits one
  level up, in `src/database/`.
- `pnpm test` failing in `src/openapi/openapi-document.spec.ts` with a large diff means a route,
  DTO or error contract changed and `pnpm openapi:generate` was not run. Regenerate; do not edit
  the JSON.
- `src/openapi/generate-openapi.ts` and `src/openapi/testing/` import `@nestjs/testing` and are
  excluded from the build in `tsconfig.build.json`; moving them pulls a dev dependency into
  `dist`.

## Conventions that apply here but are owned centrally

These stay in `.claude/rules/` (repo root) because they apply to every workspace, not
just this one — duplicating them here would create a second copy that drifts. They
load automatically when Claude reads a matching file:

- `code-design.md`, `constants.md` — `packages/**/*.{ts,tsx}`
- `testing.md` — test files and configs across every package
- `api-docs.md` — controllers, `dto/` and `errors/*.exception.ts` under `packages/engine/src`, and
  `src/openapi/`
