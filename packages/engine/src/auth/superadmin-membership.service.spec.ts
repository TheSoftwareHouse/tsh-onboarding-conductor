import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SuperadminMembershipService } from './superadmin-membership.service';

const memberRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'm1',
  organizationId: 'org-1',
  userId: 'u1',
  role: 'manager',
  superadminGrant: false,
  roleBeforeGrant: null,
  ...overrides,
});

describe('SuperadminMembershipService', () => {
  const poolQuery = jest.fn();
  const clientQuery = jest.fn();
  const release = jest.fn();
  const record = jest.fn();

  const create = (config: Record<string, string> = {}) =>
    new SuperadminMembershipService(
      new ConfigService(config),
      { query: poolQuery, connect: async () => ({ query: clientQuery, release }) } as never,
      { record },
    );

  /** Answers the reads the service makes inside its transaction; every write reports the rows it was given. */
  const answerReads = (reads: {
    users?: unknown[];
    role?: string | null;
    organizations?: unknown[];
    members?: unknown[];
    granted?: unknown[];
  }) =>
    clientQuery.mockImplementation(async (sql: string, params: unknown[] = []) => {
      if (sql.startsWith('SELECT "role" FROM "user"')) {
        return { rows: reads.role === undefined ? [] : [{ role: reads.role }] };
      }

      if (sql.startsWith('SELECT "id" FROM "user"')) {
        return { rows: reads.users ?? [] };
      }

      if (sql.startsWith('SELECT "id" FROM "organization"')) {
        return { rows: reads.organizations ?? [] };
      }

      if (sql.includes('"superadminGrant" = true AND')) {
        return { rows: reads.granted ?? [] };
      }

      if (sql.includes('FROM "member"') && sql.startsWith('SELECT')) {
        return { rows: reads.members ?? [] };
      }

      if (sql.startsWith('INSERT')) {
        const [, organizationIds, userIds] = params as string[][];

        return {
          rows: organizationIds.map((id, i) => ({ organizationId: id, userId: userIds[i] })),
        };
      }

      if (sql.startsWith('UPDATE') || sql.startsWith('DELETE')) {
        return { rows: (params[0] as string[]).map((id) => ({ id })) };
      }

      return { rows: [] };
    });

  const statements = () => clientQuery.mock.calls.map(([sql]) => String(sql).trim().split(' ')[0]);

  beforeEach(() => {
    jest.resetAllMocks();
    record.mockResolvedValue(undefined);
    poolQuery.mockResolvedValue({ rows: [{ id: 'u1', email: 'a@example.com' }] });
  });

  it('promotes a member in every organisation and audits each grant with the operator', async () => {
    answerReads({
      role: 'superadmin',
      organizations: [{ id: 'org-1' }, { id: 'org-2' }],
      members: [memberRow()],
    });

    await create().syncUser('u1', 'operator-1');

    expect(statements().filter((name) => name !== 'SELECT')).toEqual([
      'BEGIN',
      'INSERT',
      'UPDATE',
      'COMMIT',
    ]);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toHaveLength(2);
    expect(record.mock.calls[0][0]).toContainEqual({
      action: 'auth.superadmin_membership_granted',
      actorId: 'operator-1',
      resourceType: 'operator',
      resourceId: 'u1',
      metadata: { email: 'a@example.com', role: 'admin', organizationId: 'org-1' },
    });
  });

  it('takes the advisory lock right after BEGIN, before reading what it plans from', async () => {
    answerReads({ role: 'superadmin', organizations: [{ id: 'org-1' }] });

    await create().syncUser('u1', 'operator-1');

    expect(clientQuery.mock.calls[0][0]).toBe('BEGIN');
    expect(clientQuery.mock.calls[1][0]).toContain('pg_advisory_xact_lock');
    expect(poolQuery).not.toHaveBeenCalledWith(
      expect.stringContaining('FROM "member"'),
      expect.anything(),
    );
  });

  it('plans revocations from the stored role, not from the request', async () => {
    answerReads({
      role: 'user',
      granted: [
        memberRow({ superadminGrant: true, role: 'admin', roleBeforeGrant: 'manager' }),
        memberRow({ id: 'm2', organizationId: 'org-2', superadminGrant: true, role: 'admin' }),
      ],
    });

    await create().syncUser('u1', 'operator-1');

    expect(statements().filter((name) => name !== 'SELECT')).toEqual([
      'BEGIN',
      'UPDATE',
      'DELETE',
      'COMMIT',
    ]);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0][0]).toContainEqual(
      expect.objectContaining({
        action: 'auth.superadmin_membership_revoked',
        metadata: { email: 'a@example.com', role: 'manager', organizationId: 'org-1' },
      }),
    );
    expect(record.mock.calls[0][0]).toContainEqual(
      expect.objectContaining({
        action: 'auth.superadmin_membership_revoked',
        metadata: { email: 'a@example.com', organizationId: 'org-2' },
      }),
    );
  });

  it('writes nothing for a user who no longer exists', async () => {
    answerReads({});

    await create().syncUser('u1', 'operator-1');

    expect(statements()).toEqual(['BEGIN', 'SELECT', 'SELECT', 'COMMIT']);
  });

  it('reconciles as the unknown actor and writes nothing when every row is granted', async () => {
    answerReads({
      users: [{ id: 'u1' }],
      organizations: [{ id: 'org-1' }],
      members: [memberRow({ superadminGrant: true, role: 'admin', roleBeforeGrant: 'manager' })],
    });

    await create().reconcile();

    expect(statements()).not.toContain('INSERT');
    expect(statements()).not.toContain('UPDATE');
    expect(record).not.toHaveBeenCalled();
  });

  it('audits a reconcile grant with the unknown actor', async () => {
    answerReads({ users: [{ id: 'u1' }], organizations: [{ id: 'org-1' }] });

    await create().reconcile();

    expect(record.mock.calls[0][0]).toContainEqual(expect.objectContaining({ actorId: 'unknown' }));
  });

  it('revokes the grants left on users who are no longer super admins', async () => {
    answerReads({
      users: [{ id: 'u1' }],
      granted: [
        memberRow({
          id: 'm9',
          userId: 'u9',
          superadminGrant: true,
          role: 'admin',
          roleBeforeGrant: 'manager',
        }),
        memberRow({
          id: 'm8',
          userId: 'u8',
          organizationId: 'org-2',
          superadminGrant: true,
          role: 'admin',
        }),
      ],
    });

    await create().reconcile();

    expect(clientQuery).toHaveBeenCalledWith(expect.stringContaining('NOT ("userId" = ANY($1))'), [
      ['u1'],
    ]);
    expect(statements().filter((name) => name !== 'SELECT')).toEqual([
      'BEGIN',
      'UPDATE',
      'DELETE',
      'COMMIT',
    ]);
    expect(record.mock.calls[0][0]).toHaveLength(2);
  });

  it('does not reconcile in worker-only mode', async () => {
    await create({ MODE: 'worker-only' }).reconcile();

    expect(clientQuery).not.toHaveBeenCalled();
  });

  it('skips an insert another replica already made', async () => {
    clientQuery.mockImplementation(async (sql: string) =>
      sql.startsWith('SELECT "role" FROM "user"')
        ? { rows: [{ role: 'superadmin' }] }
        : sql.startsWith('SELECT "id" FROM "organization"')
          ? { rows: [{ id: 'org-1' }] }
          : { rows: [] },
    );

    await create().syncUser('u1', 'operator-1');

    expect(record).not.toHaveBeenCalled();
  });

  it('rolls back and rethrows when a write fails', async () => {
    clientQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT "role" FROM "user"')) {
        return { rows: [{ role: 'superadmin' }] };
      }

      if (sql.startsWith('SELECT "id" FROM "organization"')) {
        return { rows: [{ id: 'org-1' }] };
      }

      if (sql.startsWith('INSERT')) {
        throw new Error('db down');
      }

      return { rows: [] };
    });

    await expect(create().syncUser('u1', 'operator-1')).rejects.toThrow('db down');

    expect(clientQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(release).toHaveBeenCalled();
  });

  it('logs a failed audit write and keeps the change', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    record.mockRejectedValue(new Error('audit down'));
    answerReads({ role: 'superadmin', organizations: [{ id: 'org-1' }] });

    await expect(create().syncUser('u1', 'operator-1')).resolves.toBeUndefined();

    expect(error).toHaveBeenCalledWith(expect.stringContaining('AUTH_CHANGE_AUDIT_FAILED'));
  });

  it('does not reject when the post-commit email lookup fails', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    poolQuery.mockRejectedValue(new Error('lookup down'));
    answerReads({ role: 'superadmin', organizations: [{ id: 'org-1' }] });

    await expect(create().syncUser('u1', 'operator-1')).resolves.toBeUndefined();

    expect(record).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('AUTH_CHANGE_AUDIT_FAILED'));
  });
});
