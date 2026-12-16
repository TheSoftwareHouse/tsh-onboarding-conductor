import { CustomerKeptData0019 } from './migrations/0019_customer_kept_data';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new CustomerKeptData0019()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0019_customer_kept_data', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(CustomerKeptData0019.name).toBe('CustomerKeptData0019');
    expect(new CustomerKeptData0019().name).toBe('0019_customer_kept_data_2057443200000');
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('adds the nullable jsonb and timestamptz columns with no default', async () => {
    expect((await runMigration('up')).slice(1, 3)).toEqual([
      'ALTER TABLE customers ADD COLUMN kept_data JSONB NULL',
      'ALTER TABLE customers ADD COLUMN kept_data_updated_at TIMESTAMPTZ NULL',
    ]);
  });

  it('indexes only plaintext kept_data values, so NULL rows are never listed', async () => {
    const statements = (await runMigration('up')).slice(3);

    expect(statements).toEqual([
      "CREATE INDEX idx_customers_plaintext_kept_data ON customers (id) WHERE NOT (kept_data ? '__tsh_enc')",
    ]);
    expect(statements.some((statement) => statement.includes('CONCURRENTLY'))).toBe(false);
  });

  it('does not touch rows', async () => {
    const statements = await runMigration('up');

    expect(statements.some((statement) => /^(INSERT|UPDATE|DELETE)/.test(statement))).toBe(false);
  });

  it('reverses its own statements in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'DROP INDEX IF EXISTS idx_customers_plaintext_kept_data',
      'ALTER TABLE customers DROP COLUMN IF EXISTS kept_data_updated_at',
      'ALTER TABLE customers DROP COLUMN IF EXISTS kept_data',
    ]);
  });
});
