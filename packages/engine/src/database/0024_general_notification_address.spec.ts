import { GeneralNotificationAddress0024 } from './migrations/0024_general_notification_address';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new GeneralNotificationAddress0024()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0024_general_notification_address', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(GeneralNotificationAddress0024.name).toBe('GeneralNotificationAddress0024');
    expect(new GeneralNotificationAddress0024().name).toBe(
      '0024_general_notification_address_2057875200000',
    );
  });

  it('sets lock_timeout before anything else, in both directions', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect((await runMigration('down'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('runs every statement of up in order', async () => {
    expect(await runMigration('up')).toEqual([
      "SET LOCAL lock_timeout = '5s'",
      'ALTER TABLE organization_settings ADD COLUMN general_notification_url TEXT NULL',
      "ALTER TABLE organization_settings ADD CONSTRAINT chk_organization_settings_general_notification_url_nonempty CHECK (general_notification_url IS NULL OR btrim(general_notification_url) <> '')",
      'ALTER TABLE client_webhook_outbox ALTER COLUMN onboarding_id DROP NOT NULL',
      'ALTER TABLE client_webhook_outbox ALTER COLUMN endpoint_url DROP NOT NULL',
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT chk_client_webhook_outbox_event_type',
      "ALTER TABLE client_webhook_outbox ADD CONSTRAINT chk_client_webhook_outbox_event_type CHECK ( event_type IN ( 'onboarding.created', 'onboarding.state_changed', 'onboarding.agreement_pending', 'business.stakeholders_updated' ) )",
      "ALTER TABLE client_webhook_outbox ADD CONSTRAINT chk_client_webhook_outbox_onboarding_event_has_onboarding CHECK (event_type NOT LIKE 'onboarding.%' OR onboarding_id IS NOT NULL)",
      "ALTER TABLE client_webhook_outbox ADD CONSTRAINT chk_client_webhook_outbox_unsent_shape CHECK ( endpoint_url IS NOT NULL OR (status = 'ERROR' AND attempts = 0 AND last_attempted_at IS NULL) )",
    ]);
  });

  it('reverses everything in down, deleting business events before restoring NOT NULL', async () => {
    const statements = await runMigration('down');
    const deleteAt = statements.indexOf(
      "DELETE FROM client_webhook_outbox WHERE event_type = 'business.stakeholders_updated'",
    );
    const notNullAt = statements.indexOf(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN endpoint_url SET NOT NULL',
    );

    expect(deleteAt).toBe(1);
    expect(notNullAt).toBeGreaterThan(deleteAt);
    expect(statements).toEqual(
      expect.arrayContaining([
        'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS chk_client_webhook_outbox_unsent_shape',
        'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS chk_client_webhook_outbox_onboarding_event_has_onboarding',
        'ALTER TABLE client_webhook_outbox ALTER COLUMN onboarding_id SET NOT NULL',
        'ALTER TABLE organization_settings DROP COLUMN IF EXISTS general_notification_url',
      ]),
    );
    expect(statements[statements.length - 1]).toBe(
      'ALTER TABLE organization_settings DROP COLUMN IF EXISTS general_notification_url',
    );
  });
});
