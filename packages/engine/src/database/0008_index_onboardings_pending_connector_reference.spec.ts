import { IndexOnboardingsPendingConnectorReference0008 } from './migrations/0008_index_onboardings_pending_connector_reference';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

/** Runs `up` or `down`, recording every statement issued, each normalized to single-line SQL. */
const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new IndexOnboardingsPendingConnectorReference0008()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0008_index_onboardings_pending_connector_reference', () => {
  it('is named for TypeORM to run it in sequence, after 0007', () => {
    expect(IndexOnboardingsPendingConnectorReference0008.name).toBe(
      'IndexOnboardingsPendingConnectorReference0008',
    );

    const name = new IndexOnboardingsPendingConnectorReference0008().name;

    expect(name).toBe('0008_index_onboardings_pending_connector_reference_2056492800000');
    expect(Number(name.slice(-13))).toBeGreaterThan(2056406400000);
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('builds the partial expression index on the park connector and reference', async () => {
    expect(await runMigration('up')).toContain(
      `CREATE INDEX idx_onboardings_pending_connector_reference ON onboardings ((pending_connector->>'connectorId'), (pending_connector->>'providerReference')) WHERE pending_connector IS NOT NULL`,
    );
  });

  it('drops the index on down', async () => {
    expect(await runMigration('down')).toContain(
      'DROP INDEX IF EXISTS idx_onboardings_pending_connector_reference',
    );
  });
});
