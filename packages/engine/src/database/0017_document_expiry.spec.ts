import { DocumentExpiry0017 } from './migrations/0017_document_expiry';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new DocumentExpiry0017()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0017_document_expiry', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(DocumentExpiry0017.name).toBe('DocumentExpiry0017');
    expect(new DocumentExpiry0017().name).toBe('0017_document_expiry_2057270400000');
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('adds the two nullable jsonb columns with no default', async () => {
    expect((await runMigration('up')).slice(1)).toEqual([
      'ALTER TABLE customers ADD COLUMN document_expiry JSONB NULL',
      'ALTER TABLE onboardings ADD COLUMN document_expiry JSONB NULL',
    ]);
  });

  it('does not touch rows', async () => {
    const statements = await runMigration('up');

    expect(statements.some((statement) => /^(INSERT|UPDATE|DELETE)/.test(statement))).toBe(false);
  });

  it('reverses its own statements in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE onboardings DROP COLUMN IF EXISTS document_expiry',
      'ALTER TABLE customers DROP COLUMN IF EXISTS document_expiry',
    ]);
  });
});
