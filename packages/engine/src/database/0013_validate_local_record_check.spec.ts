import { ValidateLocalRecordCheck0013 } from './migrations/0013_validate_local_record_check';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new ValidateLocalRecordCheck0013()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0013_validate_local_record_check', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(ValidateLocalRecordCheck0013.name).toBe('ValidateLocalRecordCheck0013');
    expect(new ValidateLocalRecordCheck0013().name).toBe(
      '0013_validate_local_record_check_2056924800000',
    );
  });

  it('holds only the VALIDATE CONSTRAINT', async () => {
    expect(await runMigration('up')).toEqual([
      'ALTER TABLE customer_data_deliveries VALIDATE CONSTRAINT chk_customer_data_deliveries_local_record',
    ]);
  });

  it('restores the NOT VALID constraint in down', async () => {
    expect(await runMigration('down')).toEqual([
      'ALTER TABLE customer_data_deliveries DROP CONSTRAINT IF EXISTS chk_customer_data_deliveries_local_record',
      "ALTER TABLE customer_data_deliveries ADD CONSTRAINT chk_customer_data_deliveries_local_record CHECK (local_record IN ('full', 'essentials')) NOT VALID",
    ]);
  });
});
