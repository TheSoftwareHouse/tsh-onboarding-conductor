import { LocalRecordDrop0012 } from './migrations/0012_local_record_drop';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new LocalRecordDrop0012()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0012_local_record_drop', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(LocalRecordDrop0012.name).toBe('LocalRecordDrop0012');
    expect(new LocalRecordDrop0012().name).toBe('0012_local_record_drop_2056838400000');
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('adds the three columns and the CHECK as NOT VALID', async () => {
    expect((await runMigration('up')).slice(1)).toEqual([
      'ALTER TABLE onboardings ADD COLUMN local_record_dropped_at TIMESTAMPTZ NULL',
      'ALTER TABLE onboarding_documents ADD COLUMN erased_at TIMESTAMPTZ NULL',
      "ALTER TABLE customer_data_deliveries ADD COLUMN local_record TEXT NOT NULL DEFAULT 'full'",
      "ALTER TABLE customer_data_deliveries ADD CONSTRAINT chk_customer_data_deliveries_local_record CHECK (local_record IN ('full', 'essentials')) NOT VALID",
    ]);
  });

  it('does not validate the CHECK or touch rows', async () => {
    const statements = await runMigration('up');

    expect(statements.some((statement) => /VALIDATE|^(INSERT|UPDATE)/.test(statement))).toBe(false);
  });

  it('reverses its own statements in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE customer_data_deliveries DROP CONSTRAINT IF EXISTS chk_customer_data_deliveries_local_record',
      'ALTER TABLE customer_data_deliveries DROP COLUMN IF EXISTS local_record',
      'ALTER TABLE onboarding_documents DROP COLUMN IF EXISTS erased_at',
      'ALTER TABLE onboardings DROP COLUMN IF EXISTS local_record_dropped_at',
    ]);
  });
});
