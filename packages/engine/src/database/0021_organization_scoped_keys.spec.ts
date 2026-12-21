import { OrganizationScopedKeys0021 } from './migrations/0021_organization_scoped_keys';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (
  direction: 'up' | 'down',
  repeatedKeys: Record<string, string[]> = {},
): Promise<{ statements: string[]; error?: Error }> => {
  const query = jest.fn<Promise<unknown>, [string]>(async (sql) => {
    const table = /^SELECT key FROM (\w+)/.exec(normalize(sql))?.[1];

    return table === undefined ? undefined : (repeatedKeys[table] ?? []).map((key) => ({ key }));
  });

  try {
    await new OrganizationScopedKeys0021()[direction]({ query } as never);
  } catch (error: unknown) {
    return { statements: query.mock.calls.map(([sql]) => normalize(sql)), error: error as Error };
  }

  return { statements: query.mock.calls.map(([sql]) => normalize(sql)) };
};

describe('0021_organization_scoped_keys', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(OrganizationScopedKeys0021.name).toBe('OrganizationScopedKeys0021');
    expect(new OrganizationScopedKeys0021().name).toBe(
      '0021_organization_scoped_keys_2057615600000',
    );
  });

  it('up sets lock_timeout, then swaps the global key constraint for a per-organisation one', async () => {
    expect((await runMigration('up')).statements).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE workflows DROP CONSTRAINT uq_workflows_key',
      'ALTER TABLE workflows ADD CONSTRAINT uq_workflows_organization_key UNIQUE (organization_id, key)',
      'DROP INDEX idx_workflows_organization',
      'ALTER TABLE agreements DROP CONSTRAINT uq_agreements_key',
      'ALTER TABLE agreements ADD CONSTRAINT uq_agreements_organization_key UNIQUE (organization_id, key)',
      'DROP INDEX idx_agreements_organization',
    ]);
  });

  it.each<[string, Record<string, string[]>]>([
    ['workflows', { workflows: ['kyc'] }],
    ['agreements', { agreements: ['terms', 'privacy'] }],
  ])(
    'down refuses, changing nothing, when a %s key repeats across organisations',
    async (table, repeatedKeys) => {
      const { statements, error } = await runMigration('down', repeatedKeys);

      expect(error?.message).toContain(`Cannot restore globally unique ${table}.key`);
      expect(error?.message).toContain(repeatedKeys[table].join(', '));
      expect(statements.filter((sql) => /^(ALTER|CREATE|DROP)/.test(sql))).toEqual([]);
    },
  );

  it('down restores the global constraints and indexes when no key repeats', async () => {
    const { statements, error } = await runMigration('down');

    expect(error).toBeUndefined();
    expect(statements.filter((sql) => !sql.startsWith('SELECT'))).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE workflows DROP CONSTRAINT uq_workflows_organization_key',
      'ALTER TABLE workflows ADD CONSTRAINT uq_workflows_key UNIQUE (key)',
      'CREATE INDEX idx_workflows_organization ON workflows (organization_id)',
      'ALTER TABLE agreements DROP CONSTRAINT uq_agreements_organization_key',
      'ALTER TABLE agreements ADD CONSTRAINT uq_agreements_key UNIQUE (key)',
      'CREATE INDEX idx_agreements_organization ON agreements (organization_id)',
    ]);
  });
});
