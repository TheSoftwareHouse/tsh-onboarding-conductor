import { CustomerDataDeliveries0009 } from './migrations/0009_customer_data_deliveries';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new CustomerDataDeliveries0009()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0009_customer_data_deliveries', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(CustomerDataDeliveries0009.name).toBe('CustomerDataDeliveries0009');
    expect(new CustomerDataDeliveries0009().name).toBe(
      '0009_customer_data_deliveries_2056579200000',
    );
  });

  it('sets lock_timeout before anything else in both directions', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect((await runMigration('down'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('creates the table without a foreign key inside CREATE TABLE', async () => {
    const statements = await runMigration('up');
    const create = statements.find((statement) =>
      statement.startsWith('CREATE TABLE customer_data_deliveries'),
    );

    expect(create).toBe(
      'CREATE TABLE customer_data_deliveries ( id UUID NOT NULL, onboarding_id UUID NOT NULL, customer_id UUID NOT NULL, organization_id TEXT NOT NULL, step_name TEXT NOT NULL, connector_id TEXT NOT NULL, connector_name TEXT NOT NULL, delivered_at TIMESTAMPTZ NOT NULL, CONSTRAINT pk_customer_data_deliveries PRIMARY KEY (id) )',
    );
    expect(create).not.toMatch(/REFERENCES|FOREIGN KEY/);
  });

  it('restricts deletion of the onboarding, the customer and the organization', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      'ALTER TABLE customer_data_deliveries ADD CONSTRAINT fk_customer_data_deliveries_onboarding FOREIGN KEY (onboarding_id) REFERENCES onboardings (id) ON DELETE RESTRICT',
    );
    expect(statements).toContain(
      'ALTER TABLE customer_data_deliveries ADD CONSTRAINT fk_customer_data_deliveries_customer FOREIGN KEY (customer_id) REFERENCES customers (id) ON DELETE RESTRICT',
    );
    expect(statements).toContain(
      'ALTER TABLE customer_data_deliveries ADD CONSTRAINT fk_customer_data_deliveries_organization FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT',
    );
  });

  it('indexes deliveries by customer and time', async () => {
    expect(await runMigration('up')).toContain(
      'CREATE INDEX idx_customer_data_deliveries_customer_delivered_at ON customer_data_deliveries (customer_id, delivered_at)',
    );
  });

  it('drops the table in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'DROP TABLE IF EXISTS customer_data_deliveries',
    ]);
  });
});
