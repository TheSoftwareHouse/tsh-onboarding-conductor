import { ApiKeys0009 } from './migrations/0009_api_keys';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new ApiKeys0009()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

// The field names of better-auth api-key plugin 1.7.25's `apikey` schema, plus the table's `id`.
const PLUGIN_FIELDS = [
  'id',
  'configId',
  'name',
  'start',
  'referenceId',
  'prefix',
  'key',
  'refillInterval',
  'refillAmount',
  'lastRefillAt',
  'enabled',
  'rateLimitEnabled',
  'rateLimitTimeWindow',
  'rateLimitMax',
  'requestCount',
  'remaining',
  'lastRequest',
  'expiresAt',
  'createdAt',
  'updatedAt',
  'permissions',
  'metadata',
];

describe('0009_api_keys', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(ApiKeys0009.name).toBe('ApiKeys0009');
    expect(new ApiKeys0009().name).toBe('0009_api_keys_2056579200000');
  });

  it('sets lock_timeout before anything else', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('creates auth."apikey" with exactly the plugin schema columns, camelCase', async () => {
    const create = (await runMigration('up'))[1];
    const columns = [...create.matchAll(/"(\w+)" (?:TEXT|INTEGER|BOOLEAN|TIMESTAMPTZ)/g)].map(
      (match) => match[1],
    );

    expect(create).toMatch(/^CREATE TABLE auth\."apikey" \(/);
    expect(columns).toEqual(PLUGIN_FIELDS);
  });

  it('requires the owner, the config and the hashed key, and carries no FOREIGN KEY clause', async () => {
    const create = (await runMigration('up'))[1];

    expect(create).toContain(`"configId" TEXT NOT NULL DEFAULT 'default'`);
    expect(create).toContain('"referenceId" TEXT NOT NULL');
    expect(create).toContain('"key" TEXT NOT NULL');
    expect(create).not.toContain('FOREIGN KEY');
  });

  it('indexes the owner, the config and the hashed key', async () => {
    expect((await runMigration('up'))[2]).toBe(
      'CREATE INDEX "apikey_configId_idx" ON auth."apikey" ("configId"); ' +
        'CREATE INDEX "apikey_referenceId_idx" ON auth."apikey" ("referenceId"); ' +
        'CREATE INDEX "apikey_key_idx" ON auth."apikey" ("key")',
    );
  });

  it('links the owner to the organisation with a standalone cascading foreign key', async () => {
    expect((await runMigration('up'))[3]).toBe(
      'ALTER TABLE auth."apikey" ADD CONSTRAINT fk_auth_apikey_organization ' +
        'FOREIGN KEY ("referenceId") REFERENCES auth."organization" ("id") ON DELETE CASCADE',
    );
  });

  it('drops the table in down', async () => {
    expect(await runMigration('down')).toEqual(['DROP TABLE auth."apikey"']);
  });
});
