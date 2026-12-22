import { EntityManager, IsNull, Repository } from 'typeorm';
import {
  AUDIT_LOG_SWEEP_SOURCE,
  CUSTOMERS_SWEEP_SOURCE,
  EncryptionKeysRepository,
  isActiveKeyConflict,
  ONBOARDINGS_SWEEP_SOURCE,
  SIGNING_SECRETS_SWEEP_SOURCE,
  SWEEP_SOURCES,
} from './encryption-keys.repository';
import { EncryptionKeyEntity } from './entity/encryption-key.entity';

// What `EncryptionSweepService.resolveTarget` produces: no source key in the steady state, because
// rotation is lazy and only plaintext rows are swept; every other key while re-encrypting.
const STEADY_TARGET = { activeKeyId: 'key-2', sourceKeyIds: [] };
const REENCRYPT_TARGET = { activeKeyId: 'key-2', sourceKeyIds: ['key-1'] };
const EXCLUDED = ['0192aaaa-0000-7000-8000-00000000000a'];

describe('EncryptionKeysRepository', () => {
  const createHarness = () => {
    // `updateRotationInterval` goes through the query builder rather than `update`, because it
    // needs `RETURNING id` — the id the write actually landed on. Every other write here still
    // uses `update`.
    const updateQueryBuilderMock = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ raw: [{ id: 'key-1' }] }),
    };
    const entityRepositoryMock = {
      insert: jest.fn().mockResolvedValue(undefined),
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn().mockReturnValue(updateQueryBuilderMock),
    } as unknown as Repository<EncryptionKeyEntity>;
    const query = jest.fn().mockResolvedValue([{ total: '0', pending: '0' }]);
    const manager = {
      getRepository: jest.fn().mockReturnValue(entityRepositoryMock),
      query,
    } as unknown as EntityManager;

    return {
      sut: new EncryptionKeysRepository(),
      manager,
      entityRepositoryMock,
      updateQueryBuilderMock,
      query,
    };
  };

  it('inserts a newly wrapped key', async () => {
    const { sut, manager, entityRepositoryMock } = createHarness();
    const activatedAt = new Date('2026-01-01T00:00:00.000Z');

    await sut.insert(manager, {
      id: 'key-1',
      wrappedKey: 'wrapped-material',
      kekFingerprint: 'fp-1',
      createdBy: 'operator@tsh.io',
      activatedAt,
      rotationInterval: '1w',
    });

    expect(manager.getRepository).toHaveBeenCalledWith(EncryptionKeyEntity);
    expect(entityRepositoryMock.insert).toHaveBeenCalledWith({
      id: 'key-1',
      wrappedKey: 'wrapped-material',
      kekFingerprint: 'fp-1',
      createdBy: 'operator@tsh.io',
      activatedAt,
      rotationInterval: '1w',
    });
  });

  describe('lockKeyProvisioning', () => {
    it('takes one transaction-scoped advisory lock, shared by every replica booting', async () => {
      const { sut, manager, query } = createHarness();

      await sut.lockKeyProvisioning(manager);
      await sut.lockKeyProvisioning(manager);

      expect(query).toHaveBeenCalledTimes(2);
      expect(query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
      expect(query.mock.calls[0]).toEqual(query.mock.calls[1]);
    });
  });

  describe('updateWrapping', () => {
    it('rewrites the wrapped material and fingerprint of one row, and nothing else', async () => {
      const { sut, manager, entityRepositoryMock } = createHarness();

      await sut.updateWrapping(manager, 'key-1', 'rewrapped', 'fp-new');

      expect(entityRepositoryMock.update).toHaveBeenCalledWith(
        { id: 'key-1' },
        { wrappedKey: 'rewrapped', kekFingerprint: 'fp-new' },
      );
    });
  });

  describe('updateRotationInterval', () => {
    it('writes the schedule onto whichever row is currently active', async () => {
      const { sut, manager, updateQueryBuilderMock } = createHarness();

      await expect(sut.updateRotationInterval(manager, '48h')).resolves.toBe('key-1');

      expect(updateQueryBuilderMock.set).toHaveBeenCalledWith({ rotationInterval: '48h' });
      expect(updateQueryBuilderMock.where).toHaveBeenCalledWith({ deletedAt: IsNull() });
    });

    it('clears the schedule with null, leaving the key itself untouched', async () => {
      const { sut, manager, updateQueryBuilderMock } = createHarness();

      await sut.updateRotationInterval(manager, null);

      expect(updateQueryBuilderMock.set).toHaveBeenCalledWith({ rotationInterval: null });
      expect(updateQueryBuilderMock.where).toHaveBeenCalledWith({ deletedAt: IsNull() });
    });

    /**
     * The whole reason this goes through `RETURNING` rather than a row the caller read first: a
     * rotation committing in between moves `deleted_at IS NULL` onto the incoming key, and the
     * schedule lands there. The id that comes back has to be that key, so the audit row names the
     * key actually carrying the schedule rather than the one the caller happened to read.
     */
    it('reports the row the UPDATE landed on, not one a caller read beforehand', async () => {
      const { sut, manager, updateQueryBuilderMock } = createHarness();
      updateQueryBuilderMock.execute.mockResolvedValue({ raw: [{ id: 'key-2' }] });

      await expect(sut.updateRotationInterval(manager, '48h')).resolves.toBe('key-2');
    });

    it('asks for the id back, so the caller never has to guess which row it wrote', async () => {
      const { sut, manager, updateQueryBuilderMock } = createHarness();

      await sut.updateRotationInterval(manager, '1w');

      expect(updateQueryBuilderMock.returning).toHaveBeenCalledWith(['id']);
    });

    it('reports no row when no key is active, rather than assuming one was written', async () => {
      const { sut, manager, updateQueryBuilderMock } = createHarness();
      updateQueryBuilderMock.execute.mockResolvedValue({ raw: [] });

      await expect(sut.updateRotationInterval(manager, '1w')).resolves.toBeNull();
    });
  });

  describe('lockKeyRotation', () => {
    it('takes one transaction-scoped advisory lock, keyed so every replica takes the same one', async () => {
      const { sut, manager, query } = createHarness();

      await sut.lockKeyRotation(manager);

      expect(query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'encryption.scheduled_rotation',
      ]);
    });
  });

  it('reads back the single row with a null deletedAt', async () => {
    const { sut, manager, entityRepositoryMock } = createHarness();

    await sut.findActive(manager);

    expect(entityRepositoryMock.findOne).toHaveBeenCalledWith({ where: { deletedAt: IsNull() } });
  });

  it('returns null when no key is active', async () => {
    const { sut, manager } = createHarness();

    await expect(sut.findActive(manager)).resolves.toBeNull();
  });

  it('reads back every key, most recent first', async () => {
    const { sut, manager, entityRepositoryMock } = createHarness();

    await sut.findAll(manager);

    expect(entityRepositoryMock.find).toHaveBeenCalledWith({ order: { createdAt: 'DESC' } });
  });

  describe('softDeleteActive', () => {
    it('soft-deletes whichever row is currently active, at the caller-supplied instant', async () => {
      const { sut, manager, entityRepositoryMock } = createHarness();
      const deletedAt = new Date('2026-01-01T00:15:00.000Z');

      await sut.softDeleteActive(manager, deletedAt);

      expect(entityRepositoryMock.update).toHaveBeenCalledTimes(1);
      expect(entityRepositoryMock.update).toHaveBeenCalledWith(
        { deletedAt: IsNull() },
        { deletedAt },
      );
    });

    it('reports how many rows it marked, and zero when nothing was active', async () => {
      const { sut, manager, entityRepositoryMock } = createHarness();

      await expect(sut.softDeleteActive(manager, new Date())).resolves.toBe(1);

      (entityRepositoryMock.update as jest.Mock).mockResolvedValueOnce({ affected: 0 });
      await expect(sut.softDeleteActive(manager, new Date())).resolves.toBe(0);

      (entityRepositoryMock.update as jest.Mock).mockResolvedValueOnce({});
      await expect(sut.softDeleteActive(manager, new Date())).resolves.toBe(0);
    });

    it('never touches wrappedKey', async () => {
      const { sut, manager, entityRepositoryMock } = createHarness();

      await sut.softDeleteActive(manager, new Date());

      const [, patch] = (entityRepositoryMock.update as jest.Mock).mock.calls[0];
      expect(patch).not.toHaveProperty('wrappedKey');
    });
  });

  describe('lockSweepAudit', () => {
    it('takes a transaction-scoped advisory lock keyed on the action and the resource id together', async () => {
      const { sut, manager, query } = createHarness();

      await sut.lockSweepAudit(manager, 'encryption.reencryption_started', 'key-1');

      expect(query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
        'encryption.reencryption_started:key-1',
      ]);
    });

    it('locks a different key for started and completed on the same resource, so they cannot block each other', async () => {
      const { sut, manager, query } = createHarness();

      await sut.lockSweepAudit(manager, 'encryption.reencryption_started', 'key-1');
      await sut.lockSweepAudit(manager, 'encryption.reencryption_completed', 'key-1');

      const [[, firstParams], [, secondParams]] = query.mock.calls as [string, string[]][][];
      expect(firstParams).not.toEqual(secondParams);
    });
  });

  describe('hasPendingSweep', () => {
    it.each([
      [ONBOARDINGS_SWEEP_SOURCE, 'onboardings', 'context'],
      [AUDIT_LOG_SWEEP_SOURCE, 'audit_log', 'metadata'],
    ])('probes plaintext rows of %#, as one indexed EXISTS', async (source, table, marker) => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([{ exists: false }]);

      await sut.hasPendingSweep(manager, source, STEADY_TARGET, EXCLUDED);

      const [sql, params] = query.mock.calls[0];
      // Never a disjunction with the enveloped half: the planner answers `EXISTS` over `OR` with
      // a sequential scan, and with lazy rotation that half can never match anything anyway.
      expect(sql.match(/EXISTS \(/g)).toHaveLength(1);
      expect(sql).toContain(`FROM ${table} WHERE`);
      expect(sql).toContain(`NOT (${marker} ? '__tsh_enc')`);
      expect(sql).not.toContain(`${marker} ->> 'k'`);
      expect(sql).toContain('NOT (id = ANY($1::uuid[]))');
      expect(params).toEqual([EXCLUDED]);
    });

    it('widens to enveloped rows on the source keys while a re-encryption stands', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([{ exists: true }]);

      await expect(
        sut.hasPendingSweep(manager, AUDIT_LOG_SWEEP_SOURCE, REENCRYPT_TARGET, []),
      ).resolves.toBe(true);

      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain("metadata ? '__tsh_enc' AND metadata ->> 'k' = ANY($1::text[])");
      expect(sql).toContain("NOT (metadata ? '__tsh_enc')");
      expect(params).toEqual([['key-1'], []]);
    });

    it('never uses an inequality on the key id, which a btree cannot serve', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([{ exists: false }]);

      await sut.hasPendingSweep(manager, ONBOARDINGS_SWEEP_SOURCE, STEADY_TARGET, []);

      const [sql] = query.mock.calls[0];
      expect(sql).not.toContain('IS DISTINCT FROM');
      expect(sql).not.toContain('<>');
    });

    it('reports false when the query returns no row', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([]);

      await expect(
        sut.hasPendingSweep(manager, ONBOARDINGS_SWEEP_SOURCE, STEADY_TARGET, []),
      ).resolves.toBe(false);
    });
  });

  describe('countSweepStatus', () => {
    it('counts plaintext rows of every table as pending, so a row on a superseded key never holds the count above zero', async () => {
      const { sut, manager, query } = createHarness();

      await sut.countSweepStatus(manager, 'key-2');

      expect(query).toHaveBeenCalledTimes(4);
      const [onboardingsSql, onboardingsParams] = query.mock.calls[0];
      const [customersSql, customersParams] = query.mock.calls[1];
      const [auditSql, auditParams] = query.mock.calls[2];
      const [signingSecretsSql] = query.mock.calls[3];
      expect(onboardingsSql).toContain('FROM onboardings');
      // One filter over both columns, so a row with two outstanding values counts once.
      expect(onboardingsSql).toContain(
        "count(*) FILTER (WHERE (NOT (context ? '__tsh_enc')) OR (NOT (document_expiry ? '__tsh_enc'))) AS pending",
      );
      expect(onboardingsSql).toContain(
        'count(*) FILTER (WHERE context IS NOT NULL OR document_expiry IS NOT NULL) AS total',
      );
      expect(customersSql).toContain('FROM customers');
      expect(customersSql).toContain(
        "count(*) FILTER (WHERE (NOT (document_expiry ? '__tsh_enc')) OR (NOT (kept_data ? '__tsh_enc'))) AS pending",
      );
      expect(customersSql).toContain(
        'count(*) FILTER (WHERE document_expiry IS NOT NULL OR kept_data IS NOT NULL) AS total',
      );
      expect(auditSql).toContain('FROM audit_log');
      expect(auditSql).toContain(
        "count(*) FILTER (WHERE (NOT (metadata ? '__tsh_enc'))) AS pending",
      );
      expect(signingSecretsSql).toContain('FROM organization_signing_secrets');
      expect(signingSecretsSql).toContain(
        "count(*) FILTER (WHERE (NOT (secret ? '__tsh_enc')) OR (NOT (previous_secret ? '__tsh_enc'))) AS pending",
      );
      expect(customersSql).not.toContain('IS DISTINCT FROM');
      expect(onboardingsSql).not.toContain('IS DISTINCT FROM');
      expect(auditSql).not.toContain('IS DISTINCT FROM');
      expect(onboardingsParams).toEqual([]);
      expect(customersParams).toEqual([]);
      expect(auditParams).toEqual([]);
    });

    it('counts values off the active key as pending in every table while a re-encryption stands, NULL columns never', async () => {
      const { sut, manager, query } = createHarness();

      await sut.countSweepStatus(manager, 'key-2', true);

      const [onboardingsSql, onboardingsParams] = query.mock.calls[0];
      const [customersSql, customersParams] = query.mock.calls[1];
      const [auditSql, auditParams] = query.mock.calls[2];
      for (const column of ['context', 'document_expiry']) {
        expect(onboardingsSql).toContain(
          `${column} ? '__tsh_enc' AND ${column} ->> 'k' IS DISTINCT FROM $1`,
        );
      }
      for (const column of ['document_expiry', 'kept_data']) {
        expect(customersSql).toContain(
          `${column} ? '__tsh_enc' AND ${column} ->> 'k' IS DISTINCT FROM $1`,
        );
      }
      expect(auditSql).toContain("metadata ? '__tsh_enc' AND metadata ->> 'k' IS DISTINCT FROM $1");
      expect(onboardingsParams).toEqual(['key-2']);
      expect(customersParams).toEqual(['key-2']);
      expect(auditParams).toEqual(['key-2']);
    });

    it('sums the counted rows of every table as numbers', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValueOnce([{ total: '7', pending: '3' }]);
      query.mockResolvedValueOnce([{ total: '2', pending: '1' }]);
      query.mockResolvedValueOnce([{ total: '20', pending: '4' }]);

      await expect(sut.countSweepStatus(manager, 'key-2')).resolves.toEqual({
        pending: 8,
        total: 29,
      });
    });

    it('reports zero for both when the queries return no row', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([]);

      await expect(sut.countSweepStatus(manager, 'key-2')).resolves.toEqual({
        pending: 0,
        total: 0,
      });
    });
  });

  describe('a source with more than one sealed column', () => {
    it('is pending when any column is plaintext, in the probe and the claim alike', async () => {
      const { sut, manager, query } = createHarness();

      for (const run of [
        () => sut.hasPendingSweep(manager, ONBOARDINGS_SWEEP_SOURCE, STEADY_TARGET, []),
        () => sut.claimPendingSweepIds(manager, ONBOARDINGS_SWEEP_SOURCE, STEADY_TARGET, 10, []),
      ]) {
        query.mockClear();
        query.mockResolvedValue([{ exists: false }]);
        await run();

        const [sql] = query.mock.calls[0];
        expect(sql).toContain(
          "((NOT (context ? '__tsh_enc')) OR (NOT (document_expiry ? '__tsh_enc'))) AND NOT (id = ANY($1::uuid[]))",
        );
      }
    });

    it('claims a row whose document_expiry alone is on a source key during a re-encryption', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([]);

      await sut.claimPendingSweepIds(manager, ONBOARDINGS_SWEEP_SOURCE, REENCRYPT_TARGET, 10, []);

      const [sql, params] = query.mock.calls[0];
      expect(sql).toContain(
        "document_expiry ? '__tsh_enc' AND document_expiry ->> 'k' = ANY($1::text[])",
      );
      expect(params).toEqual([['key-1'], [], 10]);
    });

    it('claims a customer whose kept_data alone is on a source key during a re-encryption', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([]);

      await sut.claimPendingSweepIds(manager, CUSTOMERS_SWEEP_SOURCE, REENCRYPT_TARGET, 10, []);

      const [sql] = query.mock.calls[0];
      expect(sql).toContain("kept_data ? '__tsh_enc' AND kept_data ->> 'k' = ANY($1::text[])");
    });

    it('probes customers on both sealed columns, which a NULL never satisfies', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([{ exists: false }]);

      await sut.hasPendingSweep(manager, CUSTOMERS_SWEEP_SOURCE, STEADY_TARGET, []);

      const [sql] = query.mock.calls[0];
      expect(sql).toContain('FROM customers WHERE');
      expect(sql).toContain(
        "((NOT (document_expiry ? '__tsh_enc')) OR (NOT (kept_data ? '__tsh_enc')))",
      );
      expect(sql).not.toContain('IS NULL');
    });
  });

  describe('claimPendingSweepIds', () => {
    it.each([
      [ONBOARDINGS_SWEEP_SOURCE, 'onboardings', 'context'],
      [AUDIT_LOG_SWEEP_SOURCE, 'audit_log', 'metadata'],
    ])(
      'claims plaintext rows of %#, skipping locked and excluded rows',
      async (source, table, marker) => {
        const { sut, manager, query } = createHarness();
        query.mockResolvedValue([]);

        await sut.claimPendingSweepIds(manager, source, STEADY_TARGET, 10, EXCLUDED);

        const [sql, params] = query.mock.calls[0];
        expect(sql).toContain(`SELECT id FROM ${table}`);
        expect(sql).toContain(`NOT (${marker} ? '__tsh_enc')`);
        expect(sql).not.toContain(`${marker} ->> 'k'`);
        expect(sql).toContain('NOT (id = ANY($1::uuid[]))');
        expect(sql).toContain('LIMIT $2');
        expect(sql).toContain('FOR UPDATE SKIP LOCKED');
        expect(sql).not.toContain('ORDER BY');
        expect(params).toEqual([EXCLUDED, 10]);
      },
    );

    it('claims plaintext rows and rows on a source key while a re-encryption stands, in both tables', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([]);

      for (const [source, marker] of [
        [ONBOARDINGS_SWEEP_SOURCE, 'context'],
        [AUDIT_LOG_SWEEP_SOURCE, 'metadata'],
      ] as const) {
        query.mockClear();
        await sut.claimPendingSweepIds(manager, source, REENCRYPT_TARGET, 10, []);

        const [sql, params] = query.mock.calls[0];
        expect(sql).toContain(`NOT (${marker} ? '__tsh_enc')`);
        expect(sql).toContain(`${marker} ? '__tsh_enc' AND ${marker} ->> 'k' = ANY($1::text[])`);
        expect(params).toEqual([['key-1'], [], 10]);
      }
    });

    it('shares its row predicates with hasPendingSweep, so the probe can never see work the claim would not', async () => {
      const { sut, manager, query } = createHarness();

      for (const [source, marker] of [
        [ONBOARDINGS_SWEEP_SOURCE, 'context'],
        [AUDIT_LOG_SWEEP_SOURCE, 'metadata'],
      ] as const) {
        query.mockClear();
        query.mockResolvedValue([{ exists: false }]);
        await sut.hasPendingSweep(manager, source, REENCRYPT_TARGET, []);
        const [probeSql] = query.mock.calls[0];
        query.mockClear();
        query.mockResolvedValue([]);
        await sut.claimPendingSweepIds(manager, source, REENCRYPT_TARGET, 10, []);
        const [claimSql] = query.mock.calls[0];

        for (const fragment of [
          `NOT (${marker} ? '__tsh_enc')`,
          `${marker} ? '__tsh_enc' AND ${marker} ->> 'k' = ANY($1::text[])`,
          'NOT (id = ANY($2::uuid[]))',
        ]) {
          expect(probeSql).toContain(fragment);
          expect(claimSql).toContain(fragment);
        }
      }
    });

    it('returns the claimed ids', async () => {
      const { sut, manager, query } = createHarness();
      query.mockResolvedValue([{ id: 'onboarding-1' }, { id: 'onboarding-2' }]);

      await expect(
        sut.claimPendingSweepIds(manager, ONBOARDINGS_SWEEP_SOURCE, STEADY_TARGET, 10, []),
      ).resolves.toEqual(['onboarding-1', 'onboarding-2']);
    });
  });

  describe('SWEEP_SOURCES', () => {
    it('moves the three audit payload columns together, and keeps an onboarding updated_at as it was', () => {
      expect(SWEEP_SOURCES).toEqual([
        ONBOARDINGS_SWEEP_SOURCE,
        CUSTOMERS_SWEEP_SOURCE,
        AUDIT_LOG_SWEEP_SOURCE,
        SIGNING_SECRETS_SWEEP_SOURCE,
      ]);
      expect(AUDIT_LOG_SWEEP_SOURCE.movedColumns).toEqual(['before', 'after', 'metadata']);
      expect(ONBOARDINGS_SWEEP_SOURCE.movedColumns).toEqual([
        'context',
        'documentExpiry',
        'updatedAt',
      ]);
      expect(CUSTOMERS_SWEEP_SOURCE.movedColumns).toEqual(['documentExpiry', 'keptData']);
      expect(SIGNING_SECRETS_SWEEP_SOURCE.movedColumns).toEqual([
        'secret',
        'previousSecret',
        'updatedAt',
      ]);
    });

    it('marks every sealed column an onboarding row can be written with on its own', () => {
      expect(ONBOARDINGS_SWEEP_SOURCE.markerColumns).toEqual(['context', 'document_expiry']);
      expect(CUSTOMERS_SWEEP_SOURCE.markerColumns).toEqual(['document_expiry', 'kept_data']);
      expect(SIGNING_SECRETS_SWEEP_SOURCE.markerColumns).toEqual(['secret', 'previous_secret']);
    });
  });
});

describe('isActiveKeyConflict', () => {
  it('matches a unique violation on uq_encryption_keys_active', () => {
    const conflict = Object.assign(new Error('duplicate key value violates unique constraint'), {
      driverError: { code: '23505', constraint: 'uq_encryption_keys_active' },
    });

    expect(isActiveKeyConflict(conflict)).toBe(true);
  });

  it('does not match a unique violation on another constraint', () => {
    expect(isActiveKeyConflict({ code: '23505', constraint: 'some_other_constraint' })).toBe(false);
  });
});
