import { Logger } from '@nestjs/common';
import {
  auditAuthChange,
  auditPasswordReset,
  auditRefusedCall,
  BeforeCallStore,
  findRefusalCode,
  revokeRemovedMemberSessions,
  describeMembershipSyncFailure,
  syncMembershipsOrRevert,
  type BeforeCallReads,
  type MembershipSyncDeps,
  type AuthChangeCall,
  type AuthChangeDeps,
} from './auth-change-audit.after-hook';

const SESSION = { user: { id: 'operator-id', email: 'operator@example.com' } };

const call = (overrides: Partial<AuthChangeCall> = {}): AuthChangeCall => ({
  request: {},
  path: '/change-password',
  body: {},
  returned: { token: 't', user: { id: 'operator-id' } },
  newSession: null,
  ...overrides,
});

function deps(overrides: Partial<AuthChangeDeps> = {}): jest.Mocked<AuthChangeDeps> {
  return {
    readSession: jest.fn().mockResolvedValue(SESSION),
    record: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as jest.Mocked<AuthChangeDeps>;
}

describe('auditAuthChange', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorLog.mockRestore());

  it('records the mapped event for the session read from the request', async () => {
    const d = deps();

    await auditAuthChange(call(), d);

    expect(d.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_changed', actorId: 'operator-id' }),
    );
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('falls back to the session the call issued when the request session is gone', async () => {
    const d = deps({ readSession: jest.fn().mockResolvedValue(null) });

    await auditAuthChange(call({ newSession: SESSION }), d);

    expect(d.record).toHaveBeenCalledWith(expect.objectContaining({ actorId: 'operator-id' }));
  });

  it('names the caller read before a call that deleted their own session', async () => {
    const d = deps({ readSession: jest.fn().mockResolvedValue(null) });

    await auditAuthChange(
      call({
        path: '/admin/revoke-user-sessions',
        body: { userId: 'operator-id' },
        returned: { success: true },
        beforeCall: { session: SESSION },
      }),
      d,
    );

    expect(d.readSession).not.toHaveBeenCalled();
    expect(d.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.user_sessions_revoked',
        actorId: 'operator-id',
        resourceId: 'operator-id',
      }),
    );
  });

  it('names the target read before a call that deleted the session naming it', async () => {
    const d = deps();

    await auditAuthChange(
      call({
        path: '/admin/revoke-user-session',
        body: { sessionToken: 'target-token' },
        returned: { success: true },
        beforeCall: { session: SESSION, targetUserId: 'u-1' },
      }),
      d,
    );

    expect(d.record).toHaveBeenCalledWith({
      action: 'auth.user_session_revoked',
      actorId: 'operator-id',
      resourceType: 'operator',
      resourceId: 'u-1',
      metadata: {},
    });
  });

  it('writes nothing for a call with no request, such as the superadmin seed', async () => {
    const d = deps();

    await auditAuthChange(call({ request: undefined }), d);

    expect(d.readSession).not.toHaveBeenCalled();
    expect(d.record).not.toHaveBeenCalled();
  });

  it('writes nothing for a call that returned an error', async () => {
    const d = deps();

    await auditAuthChange(call({ returned: new Error('refused') }), d);

    expect(d.readSession).not.toHaveBeenCalled();
    expect(d.record).not.toHaveBeenCalled();
  });

  it('writes nothing for a path that changes nothing worth auditing', async () => {
    const d = deps();

    await auditAuthChange(call({ path: '/sign-in/email' }), d);

    expect(d.readSession).not.toHaveBeenCalled();
    expect(d.record).not.toHaveBeenCalled();
  });

  it('reads no session for a TOTP code verified at sign-in', async () => {
    const d = deps();
    const issued = { ...SESSION, session: { token: 'new-token' } };

    await auditAuthChange(
      call({
        path: '/two-factor/verify-totp',
        returned: { token: 'new-token' },
        newSession: issued,
      }),
      d,
    );

    expect(d.readSession).not.toHaveBeenCalled();
    expect(d.record).not.toHaveBeenCalled();
  });

  it('resolves and reports the failure when the write rejects', async () => {
    const failure = new Error('db down');
    const d = deps({ record: jest.fn().mockRejectedValue(failure) });

    await expect(auditAuthChange(call(), d)).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledWith(
      'AUTH_CHANGE_AUDIT_FAILED path="/change-password" reason="db down"',
    );
  });

  it('resolves and reports the failure when the session read rejects', async () => {
    const failure = new Error('session store down');
    const d = deps({ readSession: jest.fn().mockRejectedValue(failure) });

    await expect(auditAuthChange(call(), d)).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledWith(
      'AUTH_CHANGE_AUDIT_FAILED path="/change-password" reason="session store down"',
    );
    expect(d.record).not.toHaveBeenCalled();
  });
});

describe('BeforeCallStore', () => {
  const REVOKE_ALL_PATH = '/admin/revoke-user-sessions';
  const REVOKE_ONE_PATH = '/admin/revoke-user-session';
  const API_KEY_DELETE_PATH = '/api-key/delete';
  const STORED_API_KEY = { name: 'Billing service', start: 'osk_ab', referenceId: 'org-1' };
  let errorLog: jest.SpyInstance;

  const reads = (overrides: Partial<BeforeCallReads> = {}): jest.Mocked<BeforeCallReads> =>
    ({
      readSession: jest.fn().mockResolvedValue(SESSION),
      findSessionUserId: jest.fn().mockResolvedValue('u-1'),
      findPlatformRole: jest.fn().mockResolvedValue('user'),
      findApiKey: jest.fn().mockResolvedValue(STORED_API_KEY),
      ...overrides,
    }) as jest.Mocked<BeforeCallReads>;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorLog.mockRestore());

  it('hands the session read before a revoke to the same request, once', async () => {
    const store = new BeforeCallStore();
    const request = {};
    const r = reads();

    await store.remember(REVOKE_ALL_PATH, request, { userId: 'u-1' }, r);

    expect(r.findSessionUserId).not.toHaveBeenCalled();
    expect(store.take({})).toBeUndefined();
    expect(store.take(request)).toEqual({ session: SESSION, targetUserId: undefined });
    expect(store.take(request)).toBeUndefined();
  });

  it('reads the caller and the owner of the session token a single revoke deletes', async () => {
    const store = new BeforeCallStore();
    const request = {};
    const r = reads();

    await store.remember(REVOKE_ONE_PATH, request, { sessionToken: 'target-token' }, r);

    expect(r.findSessionUserId).toHaveBeenCalledWith('target-token');
    expect(store.take(request)).toEqual({ session: SESSION, targetUserId: 'u-1' });
  });

  it('leaves the target unread when no session has the token', async () => {
    const store = new BeforeCallStore();
    const request = {};

    await store.remember(
      REVOKE_ONE_PATH,
      request,
      { sessionToken: 'gone' },
      reads({ findSessionUserId: jest.fn().mockResolvedValue(null) }),
    );

    expect(store.take(request)).toEqual({ session: SESSION, targetUserId: undefined });
  });

  it('reads nothing for a path that deletes no session', async () => {
    const store = new BeforeCallStore();
    const r = reads();

    await store.remember('/admin/ban-user', {}, { userId: 'u-1' }, r);

    expect(r.readSession).not.toHaveBeenCalled();
    expect(r.findSessionUserId).not.toHaveBeenCalled();
    expect(r.findApiKey).not.toHaveBeenCalled();
  });

  it('reads the API key a revoke deletes, and nothing else', async () => {
    const store = new BeforeCallStore();
    const request = {};
    const r = reads();

    await store.remember(API_KEY_DELETE_PATH, request, { keyId: 'key-1' }, r);

    expect(r.findApiKey).toHaveBeenCalledWith('key-1');
    expect(r.readSession).not.toHaveBeenCalled();
    expect(store.take(request)).toEqual({ deletedApiKey: STORED_API_KEY });
  });

  it('leaves the key unread when no key has the id', async () => {
    const store = new BeforeCallStore();
    const request = {};

    await store.remember(
      API_KEY_DELETE_PATH,
      request,
      { keyId: 'gone' },
      reads({ findApiKey: jest.fn().mockResolvedValue(null) }),
    );

    expect(store.take(request)).toEqual({ deletedApiKey: undefined });
  });

  it.each(['/api-key/create', '/api-key/update'])(
    'reads no key for %s, which answers with the key itself',
    async (path) => {
      const store = new BeforeCallStore();
      const r = reads();

      await store.remember(path, {}, { keyId: 'key-1' }, r);

      expect(r.findApiKey).not.toHaveBeenCalled();
    },
  );

  it('reads nothing for a call with no request', async () => {
    const store = new BeforeCallStore();
    const r = reads();

    await store.remember(REVOKE_ALL_PATH, undefined, {}, r);

    expect(r.readSession).not.toHaveBeenCalled();
    expect(store.take(undefined)).toBeUndefined();
  });

  it('resolves and reports a failed read, so the call still runs', async () => {
    const store = new BeforeCallStore();
    const request = {};

    await expect(
      store.remember(
        REVOKE_ALL_PATH,
        request,
        {},
        reads({ readSession: jest.fn().mockRejectedValue(new Error('store down')) }),
      ),
    ).resolves.toBeUndefined();

    expect(store.take(request)).toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      'AUTH_CHANGE_AUDIT_FAILED path="/admin/revoke-user-sessions" reason="store down"',
    );
  });
});

describe('auditPasswordReset', () => {
  const USER = { id: 'u-1', email: 'u@example.com' };
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorLog.mockRestore());

  it('records the reset against the user it names', async () => {
    const record = jest.fn().mockResolvedValue(undefined);

    await auditPasswordReset(USER, {}, record);

    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'auth.password_reset', actorId: 'u-1', resourceId: 'u-1' }),
    );
  });

  it('writes nothing for a reset with no request', async () => {
    const record = jest.fn();

    await auditPasswordReset(USER, undefined, record);

    expect(record).not.toHaveBeenCalled();
  });

  it('resolves and reports the failure when the write rejects', async () => {
    const record = jest.fn().mockRejectedValue(new Error('db down'));

    await expect(auditPasswordReset(USER, {}, record)).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledWith(
      'AUTH_CHANGE_AUDIT_FAILED path="/reset-password" reason="db down"',
    );
  });
});

describe('findRefusalCode', () => {
  const refusal = (statusCode: number, code?: string) =>
    Object.assign(new Error('refused'), { statusCode, body: { code } });

  it('returns the error code of a 403', () => {
    expect(findRefusalCode(refusal(403, 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER'))).toBe(
      'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER',
    );
  });

  it('falls back to FORBIDDEN when the 403 carries no code', () => {
    expect(findRefusalCode(refusal(403))).toBe('FORBIDDEN');
  });

  it('leaves out a refused sign-in, which is not audited', () => {
    expect(findRefusalCode(refusal(403, 'NO_ORGANIZATION_ACCESS'))).toBeUndefined();
  });

  it.each([refusal(400, 'BAD'), refusal(401, 'NO'), { statusCode: 403 }, null, undefined])(
    'returns nothing for %p',
    (returned) => {
      expect(findRefusalCode(returned)).toBeUndefined();
    },
  );
});

describe('auditRefusedCall', () => {
  let errorLog: jest.SpyInstance;
  const refused = (overrides: Record<string, unknown> = {}) => ({
    request: {},
    path: '/organization/update-member-role',
    endpoint: { method: 'POST', path: '/v1/auth/organization/update-member-role' },
    code: 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER',
    ...overrides,
  });
  const refusalDeps = (readSession = jest.fn().mockResolvedValue(SESSION)) => ({
    readSession,
    record: jest.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorLog.mockRestore());

  it('records a permission_missing event naming the caller and the error code', async () => {
    const d = refusalDeps();

    await auditRefusedCall(refused(), d);

    expect(d.record).toHaveBeenCalledWith({
      outcome: 'permission_missing',
      endpoint: { method: 'POST', path: '/v1/auth/organization/update-member-role' },
      operator: {
        userId: 'operator-id',
        email: 'operator@example.com',
        platformRole: null,
        organizationId: null,
      },
      requiredPermission: 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER',
    });
  });

  it('names the unknown actor when no session can be read', async () => {
    const d = refusalDeps(jest.fn().mockResolvedValue(null));

    await auditRefusedCall(refused(), d);

    expect(d.record).toHaveBeenCalledWith(
      expect.objectContaining({ operator: expect.objectContaining({ userId: 'unknown' }) }),
    );
  });

  it('writes nothing for a path outside the audited table or a call with no request', async () => {
    const d = refusalDeps();

    await auditRefusedCall(refused({ path: '/sign-in/email' }), d);
    await auditRefusedCall(refused({ request: undefined }), d);

    expect(d.record).not.toHaveBeenCalled();
  });

  it('resolves and reports the failure when the write rejects', async () => {
    const d = refusalDeps();
    d.record.mockRejectedValue(new Error('db down'));

    await expect(auditRefusedCall(refused(), d)).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledWith(
      'AUTH_CHANGE_AUDIT_FAILED path="/organization/update-member-role" reason="db down"',
    );
  });
});

describe('revokeRemovedMemberSessions', () => {
  let errorLog: jest.SpyInstance;
  const removal = (overrides: Record<string, unknown> = {}) => ({
    request: {},
    path: '/organization/remove-member',
    returned: { member: { userId: 'removed-id' } },
    ...overrides,
  });
  const removalDeps = () => ({
    readSession: jest.fn().mockResolvedValue(SESSION),
    deleteSessions: jest.fn().mockResolvedValue(undefined),
    record: jest.fn().mockResolvedValue(undefined),
  });

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorLog.mockRestore());

  it('deletes the removed user sessions and audits it with the remover as actor', async () => {
    const d = removalDeps();

    await revokeRemovedMemberSessions(removal(), d);

    expect(d.deleteSessions).toHaveBeenCalledWith('removed-id');
    expect(d.record).toHaveBeenCalledWith({
      action: 'auth.user_sessions_revoked',
      actorId: 'operator-id',
      resourceType: 'operator',
      resourceId: 'removed-id',
      metadata: {},
    });
  });

  it.each([
    removal({ path: '/organization/leave' }),
    removal({ request: undefined }),
    removal({ returned: new Error('refused') }),
    removal({ returned: {} }),
  ])('does nothing for %p', async (call) => {
    const d = removalDeps();

    await revokeRemovedMemberSessions(call, d);

    expect(d.deleteSessions).not.toHaveBeenCalled();
    expect(d.record).not.toHaveBeenCalled();
  });

  it('resolves, logs and writes no row when the delete fails', async () => {
    const d = removalDeps();
    d.deleteSessions.mockRejectedValue(new Error('db down'));

    await expect(revokeRemovedMemberSessions(removal(), d)).resolves.toBeUndefined();

    expect(d.record).not.toHaveBeenCalled();
    expect(errorLog).toHaveBeenCalledWith(
      'AUTH_CHANGE_AUDIT_FAILED path="/organization/remove-member" reason="db down"',
    );
  });
});

describe('BeforeCallStore platform role', () => {
  const reads = (role: string | null | undefined): jest.Mocked<BeforeCallReads> =>
    ({
      readSession: jest.fn(),
      findSessionUserId: jest.fn(),
      findPlatformRole: jest.fn().mockResolvedValue(role),
      findApiKey: jest.fn(),
    }) as jest.Mocked<BeforeCallReads>;

  it('remembers the role a set-role call replaces', async () => {
    const store = new BeforeCallStore();
    const request = {};
    const r = reads('user');

    await store.remember('/admin/set-role', request, { userId: 'u-1', role: 'superadmin' }, r);

    expect(r.findPlatformRole).toHaveBeenCalledWith('u-1');
    expect(store.take(request)?.previousRole).toBe('user');
  });

  it('reads no role for a call that does not change one', async () => {
    const store = new BeforeCallStore();
    const request = {};
    const r = reads('user');

    await store.remember('/admin/ban-user', request, { userId: 'u-1' }, r);

    expect(r.findPlatformRole).not.toHaveBeenCalled();
    expect(store.take(request)).toBeUndefined();
  });
});

describe('syncMembershipsOrRevert', () => {
  let errorLog: jest.SpyInstance;
  const failure = new Error('sync failed');

  const syncDeps = (overrides: Partial<MembershipSyncDeps> = {}): jest.Mocked<MembershipSyncDeps> =>
    ({
      syncUser: jest.fn().mockResolvedValue(undefined),
      restoreRole: jest.fn().mockResolvedValue('target@example.com'),
      record: jest.fn().mockResolvedValue(undefined),
      failure: jest.fn().mockReturnValue(failure),
      ...overrides,
    }) as jest.Mocked<MembershipSyncDeps>;

  const input = { userId: 'u-1', actorId: 'operator-id', previousRole: 'user' as string | null };

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => errorLog.mockRestore());

  it('changes nothing when the sync succeeds', async () => {
    const d = syncDeps();

    await expect(syncMembershipsOrRevert(input, d)).resolves.toBeUndefined();

    expect(d.restoreRole).not.toHaveBeenCalled();
  });

  it('restores the previous role, audits the revert and fails the call when the sync fails', async () => {
    const d = syncDeps({ syncUser: jest.fn().mockRejectedValue(new Error('db down')) });

    await expect(syncMembershipsOrRevert(input, d)).rejects.toBe(failure);

    expect(d.restoreRole).toHaveBeenCalledWith('u-1', 'user');
    expect(d.failure).toHaveBeenCalledWith(true);
    expect(d.record).toHaveBeenCalledWith({
      action: 'auth.user_role_change_reverted',
      actorId: 'operator-id',
      resourceType: 'operator',
      resourceId: 'u-1',
      metadata: { email: 'target@example.com', role: 'user' },
    });
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('SUPERADMIN_MEMBERSHIP_SYNC_FAILED'),
    );
  });

  it('still fails the call and logs when the revert itself fails', async () => {
    const d = syncDeps({
      syncUser: jest.fn().mockRejectedValue(new Error('db down')),
      restoreRole: jest.fn().mockRejectedValue(new Error('revert down')),
    });

    await expect(syncMembershipsOrRevert(input, d)).rejects.toBe(failure);

    expect(d.record).not.toHaveBeenCalled();
    expect(d.failure).toHaveBeenCalledWith(false);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining('SUPERADMIN_ROLE_REVERT_FAILED'));
  });

  it('reports no revert when the user is gone and no row was written back', async () => {
    const d = syncDeps({
      syncUser: jest.fn().mockRejectedValue(new Error('db down')),
      restoreRole: jest.fn().mockResolvedValue(undefined),
    });

    await expect(syncMembershipsOrRevert(input, d)).rejects.toBe(failure);

    expect(d.record).not.toHaveBeenCalled();
    expect(d.failure).toHaveBeenCalledWith(false);
  });

  it('fails the call without a revert when no earlier role was read', async () => {
    const d = syncDeps({ syncUser: jest.fn().mockRejectedValue(new Error('db down')) });

    await expect(syncMembershipsOrRevert({ ...input, previousRole: undefined }, d)).rejects.toBe(
      failure,
    );

    expect(d.restoreRole).not.toHaveBeenCalled();
    expect(d.failure).toHaveBeenCalledWith(false);
  });
});

describe('describeMembershipSyncFailure', () => {
  it('says nothing changed only for a reverted set-role', () => {
    expect(describeMembershipSyncFailure('/admin/set-role', true)).toBe(
      "The role could not be changed because the user's organization memberships could not be updated. Nothing was changed.",
    );
  });

  it('says the user was created with the default role when a create-user was reverted', () => {
    expect(describeMembershipSyncFailure('/admin/create-user', true)).toBe(
      'The user was created with the role user, because their organization memberships could not be updated for the role asked for.',
    );
  });

  it('says the other changes were kept when an update-user was reverted', () => {
    expect(describeMembershipSyncFailure('/admin/update-user', true)).toBe(
      "The role change was undone because the user's organization memberships could not be updated. The other changes were saved.",
    );
  });

  it('says the role stands when nothing was written back', () => {
    expect(describeMembershipSyncFailure('/admin/set-role', false)).toBe(
      "The role was changed, but the user's organization memberships could not be updated. They are brought in line at the next engine start.",
    );
  });
});
