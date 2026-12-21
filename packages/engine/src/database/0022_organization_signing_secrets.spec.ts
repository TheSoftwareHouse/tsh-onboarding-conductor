import { OrganizationSigningSecrets0022 } from './migrations/0022_organization_signing_secrets';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new OrganizationSigningSecrets0022()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0022_organization_signing_secrets', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(OrganizationSigningSecrets0022.name).toBe('OrganizationSigningSecrets0022');
    expect(new OrganizationSigningSecrets0022().name).toBe(
      '0022_organization_signing_secrets_2057702400000',
    );
  });

  it('sets lock_timeout before anything else, in both directions', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect((await runMigration('down'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('creates the table with its CHECK and without a foreign key inside CREATE TABLE', async () => {
    const statements = await runMigration('up');
    const create = statements.find((statement) =>
      statement.startsWith('CREATE TABLE organization_signing_secrets'),
    );

    expect(create).toBe(
      'CREATE TABLE organization_signing_secrets ( id UUID NOT NULL, organization_id TEXT NOT NULL, secret JSONB NOT NULL, previous_secret JSONB, previous_expires_at TIMESTAMPTZ, rotated_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT pk_organization_signing_secrets PRIMARY KEY (id), CONSTRAINT uq_organization_signing_secrets_organization_id UNIQUE (organization_id), CONSTRAINT chk_organization_signing_secrets_previous CHECK ((previous_secret IS NULL) = (previous_expires_at IS NULL)) )',
    );
    expect(create).not.toMatch(/REFERENCES|FOREIGN KEY/);
  });

  it('indexes the values still stored as plain JSON, for the encryption sweep', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      "CREATE INDEX idx_organization_signing_secrets_plaintext_secret ON organization_signing_secrets (id) WHERE NOT (secret ? '__tsh_enc')",
    );
    expect(statements).toContain(
      "CREATE INDEX idx_organization_signing_secrets_plaintext_previous_secret ON organization_signing_secrets (id) WHERE NOT (previous_secret ? '__tsh_enc')",
    );
  });

  it('restricts deletion of the owning organization on both tables', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      'ALTER TABLE organization_signing_secrets ADD CONSTRAINT fk_organization_signing_secrets_organization FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT',
    );
    expect(statements).toContain(
      'ALTER TABLE client_webhook_outbox ADD CONSTRAINT fk_client_webhook_outbox_organization FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT',
    );
  });

  it('adds the outbox column nullable, backfills it, drops orphans, then makes it NOT NULL and indexes it', async () => {
    const statements = await runMigration('up');
    const at = (sql: string): number => statements.indexOf(sql);

    const add = at('ALTER TABLE client_webhook_outbox ADD COLUMN organization_id TEXT');
    const backfill = statements.findIndex((statement) =>
      statement.startsWith(
        'UPDATE client_webhook_outbox SET organization_id = onboardings.organization_id',
      ),
    );
    const orphans = at('DELETE FROM client_webhook_outbox WHERE organization_id IS NULL');
    const notNull = at(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN organization_id SET NOT NULL',
    );
    const index = at(
      'CREATE INDEX idx_client_webhook_outbox_organization_id ON client_webhook_outbox (organization_id)',
    );

    expect(add).toBeGreaterThan(0);
    expect(backfill).toBeGreaterThan(add);
    expect(orphans).toBeGreaterThan(backfill);
    expect(notNull).toBeGreaterThan(orphans);
    expect(index).toBeGreaterThan(notNull);
    expect(statements[backfill]).toContain(
      'WHERE onboardings.id = client_webhook_outbox.onboarding_id',
    );
  });

  it('reverses everything in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'DROP INDEX IF EXISTS idx_client_webhook_outbox_organization_id',
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS fk_client_webhook_outbox_organization',
      'ALTER TABLE client_webhook_outbox DROP COLUMN IF EXISTS organization_id',
      'DROP INDEX IF EXISTS idx_organization_signing_secrets_plaintext_previous_secret',
      'DROP INDEX IF EXISTS idx_organization_signing_secrets_plaintext_secret',
      'DROP TABLE IF EXISTS organization_signing_secrets',
    ]);
  });
});
