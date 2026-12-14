import { EncryptionMasterKeyFingerprint0016 } from './migrations/0016_encryption_master_key_fingerprint';

// Sits beside the migrations directory rather than in it: the migrations glob loads every file
// there as a migration, and a spec is not one.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new EncryptionMasterKeyFingerprint0016()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

describe('0016_encryption_master_key_fingerprint', () => {
  it('is named for TypeORM to run it in sequence', () => {
    expect(EncryptionMasterKeyFingerprint0016.name).toBe('EncryptionMasterKeyFingerprint0016');
    const { name } = new EncryptionMasterKeyFingerprint0016();

    expect(name).toBe('0016_encryption_master_key_fingerprint_2057184000000');
    // After every migration on develop, the latest being 0015_businesses.
    expect(Number(name.slice(-13))).toBeGreaterThan(2057097600000);
  });

  it('sets lock_timeout before anything else in both directions', async () => {
    expect((await runMigration('up'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
    expect((await runMigration('down'))[0]).toBe("SET LOCAL lock_timeout = '5s'");
  });

  it('indexes the audit rows still in plaintext, then adds the nullable fingerprint column', async () => {
    expect((await runMigration('up')).slice(1)).toEqual([
      "CREATE INDEX idx_audit_log_plaintext_payload ON audit_log (id) WHERE NOT (metadata ? '__tsh_enc')",
      'ALTER TABLE encryption_keys ADD COLUMN kek_fingerprint VARCHAR(32) NULL',
    ]);
  });

  it('reverses both in down', async () => {
    expect((await runMigration('down')).slice(1)).toEqual([
      'DROP INDEX idx_audit_log_plaintext_payload',
      'ALTER TABLE encryption_keys DROP COLUMN kek_fingerprint',
    ]);
  });
});
