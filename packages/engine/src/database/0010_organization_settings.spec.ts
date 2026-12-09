import { OrganizationSettings0010 } from './migrations/0010_organization_settings';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new OrganizationSettings0010()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0010_organization_settings', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(OrganizationSettings0010.name).toBe('OrganizationSettings0010');
    expect(new OrganizationSettings0010().name).toBe('0010_organization_settings_2056665600000');
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('creates the table with the CHECK and without a foreign key inside CREATE TABLE', async () => {
    const statements = await runMigration('up');
    const create = statements.find((statement) =>
      statement.startsWith('CREATE TABLE organization_settings'),
    );

    expect(create).toBe(
      "CREATE TABLE organization_settings ( organization_id TEXT NOT NULL, local_record TEXT NOT NULL DEFAULT 'full', updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT pk_organization_settings PRIMARY KEY (organization_id), CONSTRAINT chk_organization_settings_local_record CHECK (local_record IN ('full', 'essentials')) )",
    );
    expect(create).not.toMatch(/REFERENCES|FOREIGN KEY/);
  });

  it('restricts deletion of the owning organization', async () => {
    expect(await runMigration('up')).toContain(
      'ALTER TABLE organization_settings ADD CONSTRAINT fk_organization_settings_organization FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT',
    );
  });

  it('inserts no rows', async () => {
    const statements = await runMigration('up');

    expect(statements.some((statement) => /^(INSERT|UPDATE)/.test(statement))).toBe(false);
  });

  it('drops the table in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'DROP TABLE IF EXISTS organization_settings',
    ]);
  });
});
