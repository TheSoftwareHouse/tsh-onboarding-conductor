import { Businesses0011 } from './migrations/0011_businesses';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new Businesses0011()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0011_businesses', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(Businesses0011.name).toBe('Businesses0011');
    expect(new Businesses0011().name).toBe('0011_businesses_2056752000000');
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('creates businesses without a foreign key inside CREATE TABLE', async () => {
    const statements = await runMigration('up');
    const create = statements.find((statement) => statement.startsWith('CREATE TABLE businesses'));

    expect(create).toBe(
      'CREATE TABLE businesses ( id UUID NOT NULL, organization_id TEXT NOT NULL, external_id VARCHAR(255), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), CONSTRAINT pk_businesses PRIMARY KEY (id) )',
    );
    expect(create).not.toMatch(/REFERENCES|FOREIGN KEY/);
  });

  it('restricts deletion of the owning organization and of a linked business', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      'ALTER TABLE businesses ADD CONSTRAINT fk_businesses_organization FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT',
    );
    expect(statements).toContain(
      'ALTER TABLE onboardings ADD CONSTRAINT fk_onboardings_business FOREIGN KEY (business_id) REFERENCES businesses (id) ON DELETE RESTRICT',
    );
  });

  it('indexes the foreign keys and makes external_id unique per organization when set', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      'CREATE INDEX idx_businesses_organization ON businesses (organization_id)',
    );
    expect(statements).toContain(
      'CREATE INDEX idx_onboardings_business ON onboardings (business_id)',
    );
    expect(statements).toContain(
      'CREATE UNIQUE INDEX uq_businesses_organization_external_id ON businesses (organization_id, external_id) WHERE external_id IS NOT NULL',
    );
  });

  it('indexes the open-without-business lookup with a partial index', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      'CREATE INDEX idx_onboardings_organization_business_external_id ON onboardings (organization_id, business_external_id) WHERE business_id IS NULL',
    );
  });

  it('adds the onboarding columns nullable, with no default and no backfill', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain('ALTER TABLE onboardings ADD COLUMN business_id UUID');
    expect(statements).toContain(
      'ALTER TABLE onboardings ADD COLUMN business_external_id VARCHAR(255)',
    );
    expect(statements.some((statement) => /^UPDATE|SET NOT NULL/.test(statement))).toBe(false);
  });

  it('adds the business_id column before the foreign key that uses it', async () => {
    const statements = await runMigration('up');

    expect(statements.indexOf('ALTER TABLE onboardings ADD COLUMN business_id UUID')).toBeLessThan(
      statements.findIndex((statement) => statement.includes('fk_onboardings_business')),
    );
  });

  it('reverses everything in down, dropping onboardings links before the table', async () => {
    const statements = await runMigration('down');

    expect(statements).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'DROP INDEX IF EXISTS idx_onboardings_organization_business_external_id',
      'DROP INDEX IF EXISTS idx_onboardings_business',
      'ALTER TABLE onboardings DROP CONSTRAINT IF EXISTS fk_onboardings_business',
      'ALTER TABLE onboardings DROP COLUMN IF EXISTS business_external_id',
      'ALTER TABLE onboardings DROP COLUMN IF EXISTS business_id',
      'DROP TABLE IF EXISTS businesses',
    ]);
  });
});
