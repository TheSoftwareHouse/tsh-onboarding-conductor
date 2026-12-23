import { OnboardingsVerificationReference0021 } from './migrations/0021_onboardings_verification_reference';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

/** Runs `up` or `down`, recording every statement issued, each normalized to single-line SQL. */
const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new OnboardingsVerificationReference0021()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0021_onboardings_verification_reference', () => {
  it('is named for TypeORM to run it in sequence, after 0020', () => {
    expect(OnboardingsVerificationReference0021.name).toBe('OnboardingsVerificationReference0021');

    const name = new OnboardingsVerificationReference0021().name;

    expect(name).toBe('0021_onboardings_verification_reference_2057616000000');
    expect(Number(name.slice(-13))).toBeGreaterThan(2057529600000);
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('adds the nullable jsonb column without a default', async () => {
    expect(await runMigration('up')).toContain(
      'ALTER TABLE onboardings ADD COLUMN verification_reference JSONB',
    );
  });

  it('backfills the reference of every park carrying one, after the column exists', async () => {
    const statements = await runMigration('up');
    const backfill =
      "UPDATE onboardings SET verification_reference = jsonb_build_object( 'connectorId', pending_connector->'connectorId', 'providerReference', pending_connector->'providerReference') WHERE pending_connector ? 'providerReference'";

    expect(statements).toContain(backfill);
    expect(statements.indexOf(backfill)).toBeGreaterThan(
      statements.indexOf('ALTER TABLE onboardings ADD COLUMN verification_reference JSONB'),
    );
  });

  it('drops the column on down', async () => {
    expect(await runMigration('down')).toContain(
      'ALTER TABLE onboardings DROP COLUMN verification_reference',
    );
  });
});
