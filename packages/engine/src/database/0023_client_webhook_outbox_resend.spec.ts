import { ClientWebhookOutboxResend0023 } from './migrations/0023_client_webhook_outbox_resend';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new ClientWebhookOutboxResend0023()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0023_client_webhook_outbox_resend', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(ClientWebhookOutboxResend0023.name).toBe('ClientWebhookOutboxResend0023');
    expect(new ClientWebhookOutboxResend0023().name).toBe(
      '0023_client_webhook_outbox_resend_2057788800000',
    );
  });

  it('sets lock_timeout before anything else, in both directions', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect((await runMigration('down'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('adds both columns nullable, backfills them, then makes event_id NOT NULL and indexes', async () => {
    const statements = await runMigration('up');
    const at = (sql: string): number => statements.indexOf(sql);
    const startingWith = (prefix: string): number =>
      statements.findIndex((statement) => statement.startsWith(prefix));

    const addEventId = at('ALTER TABLE client_webhook_outbox ADD COLUMN event_id UUID');
    const addLastAttempted = at(
      'ALTER TABLE client_webhook_outbox ADD COLUMN last_attempted_at TIMESTAMPTZ',
    );
    const backfillEventId = startingWith('UPDATE client_webhook_outbox SET event_id =');
    const backfillLastAttempted = startingWith(
      'UPDATE client_webhook_outbox SET last_attempted_at = updated_at',
    );
    const notNull = at('ALTER TABLE client_webhook_outbox ALTER COLUMN event_id SET NOT NULL');
    const unique = at(
      'CREATE UNIQUE INDEX uq_client_webhook_outbox_event_id ON client_webhook_outbox (event_id)',
    );
    const partial = startingWith('CREATE INDEX idx_client_webhook_outbox_undelivered');

    expect(addEventId).toBeGreaterThan(0);
    expect(addLastAttempted).toBeGreaterThan(0);
    expect(backfillEventId).toBeGreaterThan(Math.max(addEventId, addLastAttempted));
    expect(backfillLastAttempted).toBeGreaterThan(Math.max(addEventId, addLastAttempted));
    expect(notNull).toBeGreaterThan(backfillEventId);
    expect(unique).toBeGreaterThan(notNull);
    expect(partial).toBeGreaterThan(notNull);
    expect(statements[backfillEventId]).toContain("(payload->'event'->>'id')::uuid");
    expect(statements[backfillLastAttempted]).toContain('WHERE attempts > 0');
  });

  it('indexes only ERROR rows, in the list order', async () => {
    const statements = await runMigration('up');

    expect(statements).toContain(
      "CREATE INDEX idx_client_webhook_outbox_undelivered ON client_webhook_outbox (organization_id, last_attempted_at DESC NULLS LAST, id) WHERE status = 'ERROR'",
    );
  });

  it('reverses everything in down', async () => {
    expect(await runMigration('down')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'DROP INDEX IF EXISTS idx_client_webhook_outbox_undelivered',
      'DROP INDEX IF EXISTS uq_client_webhook_outbox_event_id',
      'ALTER TABLE client_webhook_outbox DROP COLUMN IF EXISTS last_attempted_at',
      'ALTER TABLE client_webhook_outbox DROP COLUMN IF EXISTS event_id',
    ]);
  });
});
