import {
  findApiKeyIdToRead,
  findSessionTokenToRead,
  isAuditedCall,
  isAuditedPath,
  readsCallerBeforeCall,
  toAuthChangeEvent,
  toPasswordResetEvent,
  type AuthChangeSession,
} from './auth-change-audit.hook';

const SESSION: AuthChangeSession = { user: { id: 'operator-id', email: 'operator@example.com' } };

describe('toAuthChangeEvent', () => {
  describe('organization paths', () => {
    it.each([
      [
        '/organization/invite-member',
        { email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
        { id: 'inv-1', email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
        'auth.invitation_created',
        'invitation',
        'inv-1',
        { email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
      ],
      [
        '/organization/cancel-invitation',
        { invitationId: 'inv-1' },
        { id: 'inv-1', email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
        'auth.invitation_canceled',
        'invitation',
        'inv-1',
        { email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
      ],
      [
        '/organization/accept-invitation',
        { invitationId: 'inv-1' },
        {
          invitation: {
            id: 'inv-1',
            email: 'new@example.com',
            role: 'manager',
            organizationId: 'org-1',
          },
          member: { id: 'm-1', userId: 'operator-id' },
        },
        'auth.invitation_accepted',
        'invitation',
        'inv-1',
        { email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
      ],
      [
        '/organization/reject-invitation',
        { invitationId: 'inv-1' },
        {
          invitation: {
            id: 'inv-1',
            email: 'new@example.com',
            role: 'manager',
            organizationId: 'org-1',
          },
          member: null,
        },
        'auth.invitation_rejected',
        'invitation',
        'inv-1',
        { email: 'new@example.com', role: 'manager', organizationId: 'org-1' },
      ],
      [
        '/organization/update-member-role',
        { memberId: 'm-1', role: 'admin', organizationId: 'org-1' },
        { id: 'm-1', userId: 'target-id', role: 'admin', organizationId: 'org-1' },
        'auth.member_role_changed',
        'operator',
        'target-id',
        { role: 'admin', organizationId: 'org-1' },
      ],
      [
        '/organization/remove-member',
        { memberIdOrEmail: 'm-1', organizationId: 'org-1' },
        { member: { id: 'm-1', userId: 'target-id', role: 'manager', organizationId: 'org-1' } },
        'auth.member_removed',
        'operator',
        'target-id',
        { role: 'manager', organizationId: 'org-1' },
      ],
      [
        '/organization/leave',
        { organizationId: 'org-1' },
        { id: 'm-1', userId: 'operator-id', role: 'manager', organizationId: 'org-1' },
        'auth.member_left',
        'operator',
        'operator-id',
        { role: 'manager', organizationId: 'org-1' },
      ],
      [
        '/organization/update',
        { data: { name: 'Acme 2' }, organizationId: 'org-1' },
        { id: 'org-1', name: 'Acme 2' },
        'auth.organization_updated',
        'organization',
        'org-1',
        { organizationId: 'org-1' },
      ],
    ])('maps %s', (path, body, returned, action, resourceType, resourceId, metadata) => {
      expect(toAuthChangeEvent(path, body, returned, SESSION)).toEqual({
        action,
        actorId: 'operator-id',
        resourceType,
        resourceId,
        metadata,
      });
    });
  });

  describe('api key paths', () => {
    const PLAIN_KEY = 'osk_plain-secret-value';
    const stored = {
      id: 'key-1',
      name: 'Billing service',
      start: 'osk_ab',
      prefix: 'osk_',
      referenceId: 'org-1',
    };

    it('maps create to the key id, label, start and organisation, never the key value', () => {
      const event = toAuthChangeEvent(
        '/api-key/create',
        { organizationId: 'org-1', configId: 'organization', name: 'Billing service' },
        { ...stored, key: PLAIN_KEY },
        SESSION,
      );

      expect(event).toEqual({
        action: 'auth.api_key_created',
        actorId: 'operator-id',
        resourceType: 'api_key',
        resourceId: 'key-1',
        metadata: { name: 'Billing service', start: 'osk_ab', organizationId: 'org-1' },
      });
      expect(JSON.stringify(event)).not.toContain(PLAIN_KEY);
      expect(event?.metadata).not.toHaveProperty('key');
    });

    it('maps update to the key the call returned', () => {
      const event = toAuthChangeEvent(
        '/api-key/update',
        { keyId: 'key-1', name: 'Renamed' },
        { ...stored, name: 'Renamed' },
        SESSION,
      );

      expect(event).toMatchObject({
        action: 'auth.api_key_updated',
        resourceType: 'api_key',
        resourceId: 'key-1',
        metadata: { name: 'Renamed', start: 'osk_ab', organizationId: 'org-1' },
      });
    });

    it('records enabled when the update set it, so a disable is not a rename', () => {
      const event = toAuthChangeEvent(
        '/api-key/update',
        { keyId: 'key-1', enabled: false },
        { ...stored, enabled: false },
        SESSION,
      );

      expect(event?.metadata).toEqual({
        name: 'Billing service',
        start: 'osk_ab',
        organizationId: 'org-1',
        enabled: false,
      });
    });

    it('records no enabled for a plain rename', () => {
      const event = toAuthChangeEvent(
        '/api-key/update',
        { keyId: 'key-1', name: 'Renamed' },
        { ...stored, name: 'Renamed' },
        SESSION,
      );

      expect(event?.metadata).not.toHaveProperty('enabled');
    });

    it('maps delete to the id in the body and the key read before the call removed it', () => {
      expect(
        toAuthChangeEvent('/api-key/delete', { keyId: 'key-1' }, { success: true }, SESSION, null, {
          deletedApiKey: { name: 'Billing service', start: 'osk_ab', referenceId: 'org-1' },
        }),
      ).toEqual({
        action: 'auth.api_key_revoked',
        actorId: 'operator-id',
        resourceType: 'api_key',
        resourceId: 'key-1',
        metadata: { name: 'Billing service', start: 'osk_ab', organizationId: 'org-1' },
      });
    });

    it('still names the revoked key by id when it could not be read first', () => {
      expect(
        toAuthChangeEvent('/api-key/delete', { keyId: 'key-1' }, { success: true }, SESSION),
      ).toMatchObject({ action: 'auth.api_key_revoked', resourceId: 'key-1', metadata: {} });
    });

    it('reads the key first only for a delete, which answers without it', () => {
      expect(findApiKeyIdToRead('/api-key/delete', { keyId: 'key-1' })).toBe('key-1');
      expect(findApiKeyIdToRead('/api-key/update', { keyId: 'key-1' })).toBeUndefined();
      expect(findApiKeyIdToRead('/api-key/delete', {})).toBeUndefined();
    });

    it.each(['/api-key/create', '/api-key/update', '/api-key/delete'])(
      'audits the refusal of %s like every other mapped path',
      (path) => {
        expect(isAuditedPath(path)).toBe(true);
      },
    );

    it.each(['/api-key/list', '/api-key/get'])(
      'audits the refusal of the read %s, though its success writes no row',
      (path) => {
        expect(isAuditedPath(path)).toBe(true);
        expect(toAuthChangeEvent(path, {}, { apiKeys: [] }, SESSION)).toBeNull();
      },
    );
  });

  describe('admin paths', () => {
    it.each([
      [
        '/admin/create-user',
        { email: 'u@example.com', password: 'p', name: 'U', role: 'user' },
        { user: { id: 'u-1', email: 'u@example.com', role: 'user' } },
        'auth.user_created',
        { email: 'u@example.com', role: 'user' },
      ],
      [
        '/admin/set-role',
        { userId: 'u-1', role: 'superadmin' },
        { user: { id: 'u-1', email: 'u@example.com', role: 'superadmin' } },
        'auth.user_role_changed',
        { email: 'u@example.com', role: 'superadmin' },
      ],
      [
        '/admin/ban-user',
        { userId: 'u-1' },
        { user: { id: 'u-1', email: 'u@example.com', role: 'user' } },
        'auth.user_banned',
        { email: 'u@example.com' },
      ],
      [
        '/admin/unban-user',
        { userId: 'u-1' },
        { user: { id: 'u-1', email: 'u@example.com', role: 'user' } },
        'auth.user_unbanned',
        { email: 'u@example.com' },
      ],
      ['/admin/remove-user', { userId: 'u-1' }, { success: true }, 'auth.user_removed', {}],
      [
        '/admin/set-user-password',
        { userId: 'u-1', newPassword: 'hunter2' },
        { status: true },
        'auth.user_password_set',
        {},
      ],
      [
        '/admin/revoke-user-sessions',
        { userId: 'u-1' },
        { success: true },
        'auth.user_sessions_revoked',
        {},
      ],
    ])('maps %s', (path, body, returned, action, metadata) => {
      expect(toAuthChangeEvent(path, body, returned, SESSION)).toEqual({
        action,
        actorId: 'operator-id',
        resourceType: 'operator',
        resourceId: 'u-1',
        metadata,
      });
    });
  });

  describe('/admin/update-user', () => {
    it('maps a role change from the user the call returns', () => {
      expect(
        toAuthChangeEvent(
          '/admin/update-user',
          { userId: 'u-1', data: { role: 'user' } },
          { id: 'u-1', email: 'u@example.com', role: 'user' },
          SESSION,
        ),
      ).toEqual({
        action: 'auth.user_role_changed',
        actorId: 'operator-id',
        resourceType: 'operator',
        resourceId: 'u-1',
        metadata: { email: 'u@example.com', role: 'user' },
      });
    });

    it('records nothing for a change that leaves the role alone', () => {
      const body = { userId: 'u-1', data: { name: 'New' } };

      expect(toAuthChangeEvent('/admin/update-user', body, { id: 'u-1' }, SESSION)).toBeNull();
      expect(isAuditedCall('/admin/update-user', { id: 'u-1' }, null, body)).toBe(false);
      expect(
        isAuditedCall('/admin/update-user', { id: 'u-1' }, null, {
          userId: 'u-1',
          data: { role: 'user' },
        }),
      ).toBe(true);
    });

    it('audits its refusal like every other mapped path', () => {
      expect(isAuditedPath('/admin/update-user')).toBe(true);
    });
  });

  describe('/admin/revoke-user-session', () => {
    it('names the owner read before the call, never the token', () => {
      const event = toAuthChangeEvent(
        '/admin/revoke-user-session',
        { sessionToken: 'target-token' },
        { success: true },
        SESSION,
        null,
        { targetUserId: 'u-1' },
      );

      expect(event).toEqual({
        action: 'auth.user_session_revoked',
        actorId: 'operator-id',
        resourceType: 'operator',
        resourceId: 'u-1',
        metadata: {},
      });
      expect(JSON.stringify(event)).not.toContain('target-token');
    });
  });

  describe('/sign-up/email', () => {
    it('names the invitee who created their own account as actor and target', () => {
      expect(
        toAuthChangeEvent(
          '/sign-up/email',
          { email: 'u@example.com', password: 'p', invitationId: 'inv-1' },
          { token: 't', user: { id: 'u-1', email: 'u@example.com' } },
          undefined,
        ),
      ).toEqual({
        action: 'auth.user_created',
        actorId: 'u-1',
        resourceType: 'operator',
        resourceId: 'u-1',
        metadata: { email: 'u@example.com' },
      });
    });
  });

  describe('own-account paths', () => {
    it.each([
      [
        '/change-password',
        { currentPassword: 'old', newPassword: 'new' },
        { token: 'session-token', user: { id: 'operator-id' } },
        'auth.password_changed',
      ],
      [
        '/two-factor/enable',
        { password: 'p' },
        { totpURI: 'otpauth://totp/x?secret=ABC', backupCodes: ['aaaa-bbbb'] },
        'auth.two_factor_enrollment_started',
      ],
      [
        '/two-factor/generate-backup-codes',
        { password: 'p' },
        { status: true, backupCodes: ['aaaa-bbbb'] },
        'auth.two_factor_backup_codes_generated',
      ],
      ['/two-factor/disable', { password: 'p' }, { status: true }, 'auth.two_factor_disabled'],
    ])('maps %s onto the signed-in user', (path, body, returned, action) => {
      expect(toAuthChangeEvent(path, body, returned, SESSION)).toEqual({
        action,
        actorId: 'operator-id',
        resourceType: 'operator',
        resourceId: 'operator-id',
        metadata: { email: 'operator@example.com' },
      });
    });
  });

  describe('a call with no session', () => {
    it('leaves a reset by token to onPasswordReset, which names the user', () => {
      expect(
        toAuthChangeEvent(
          '/reset-password',
          { newPassword: 'n', token: 't' },
          { status: true },
          null,
        ),
      ).toBeNull();
    });

    it.each([
      ['/admin/create-user', { email: 'u@example.com' }, { user: { id: 'u-1' } }],
      ['/admin/set-role', { userId: 'u-1', role: 'user' }, { user: { id: 'u-1' } }],
      ['/admin/ban-user', { userId: 'u-1' }, { user: { id: 'u-1' } }],
      ['/admin/unban-user', { userId: 'u-1' }, { user: { id: 'u-1' } }],
    ])('never names the target as actor for %s', (path, body, returned) => {
      expect(toAuthChangeEvent(path, body, returned, undefined)).toMatchObject({
        actorId: 'unknown',
        resourceId: 'u-1',
      });
    });

    it('takes the returned user as actor for a password change, where the caller is the user', () => {
      expect(
        toAuthChangeEvent(
          '/change-password',
          {},
          { token: 't', user: { id: 'operator-id' } },
          undefined,
        ),
      ).toMatchObject({ actorId: 'operator-id' });
    });
  });

  describe('/two-factor/verify-totp', () => {
    const issued: AuthChangeSession = { ...SESSION, session: { token: 'new-token' } };

    it('records the enabling when the call replaced the session and answered with the old token', () => {
      expect(
        toAuthChangeEvent(
          '/two-factor/verify-totp',
          { code: '123456' },
          { token: 'old-token' },
          issued,
          issued,
        ),
      ).toEqual({
        action: 'auth.two_factor_enabled',
        actorId: 'operator-id',
        resourceType: 'operator',
        resourceId: 'operator-id',
        metadata: { email: 'operator@example.com' },
      });
    });

    it('names the operator from the issued session when the old one is already gone', () => {
      expect(
        toAuthChangeEvent('/two-factor/verify-totp', {}, { token: 'old-token' }, issued, issued),
      ).toMatchObject({ actorId: 'operator-id' });
    });

    it('records nothing for a sign-in verification, which answers with the token it issued', () => {
      expect(
        toAuthChangeEvent('/two-factor/verify-totp', {}, { token: 'new-token' }, issued, issued),
      ).toBeNull();
    });

    it('records nothing when no session was issued, as for a code checked on a live session', () => {
      expect(
        toAuthChangeEvent('/two-factor/verify-totp', {}, { token: 'old-token' }, SESSION, null),
      ).toBeNull();
    });
  });

  it('returns null for a path that changes nothing worth auditing', () => {
    expect(toAuthChangeEvent('/sign-in/email', {}, { token: 't' }, SESSION)).toBeNull();
    expect(toAuthChangeEvent('/organization/list', {}, [], SESSION)).toBeNull();
    expect(toAuthChangeEvent('/constructor', {}, {}, SESSION)).toBeNull();
  });

  it('survives a returned value or body of an unexpected shape', () => {
    expect(toAuthChangeEvent('/organization/accept-invitation', undefined, null, SESSION)).toEqual({
      action: 'auth.invitation_accepted',
      actorId: 'operator-id',
      resourceType: 'invitation',
      resourceId: 'unknown',
      metadata: {},
    });
  });

  it('never lets a secret reach the metadata', () => {
    const body = {
      userId: 'u-1',
      email: 'u@example.com',
      password: 'p-secret',
      newPassword: 'np-secret',
      currentPassword: 'cp-secret',
      token: 't-secret',
      code: '123456',
      backupCodes: ['bc-secret'],
    };
    const returned = {
      token: 't-secret',
      totpURI: 'otpauth://totp/x?secret=totp-secret',
      backupCodes: ['bc-secret'],
      user: { id: 'u-1', email: 'u@example.com', role: 'user', password: 'p-secret' },
    };
    const paths = [
      '/admin/create-user',
      '/admin/set-user-password',
      '/change-password',
      '/two-factor/enable',
      '/two-factor/disable',
      '/two-factor/generate-backup-codes',
      '/sign-up/email',
    ];
    const issued: AuthChangeSession = { ...SESSION, session: { token: 'new-token' } };

    for (const path of paths) {
      const serialized = JSON.stringify(toAuthChangeEvent(path, body, returned, SESSION));

      expect(serialized).not.toMatch(/secret|123456/);
    }

    const enrolment = toAuthChangeEvent('/two-factor/verify-totp', body, returned, issued, issued);

    expect(JSON.stringify(enrolment)).not.toMatch(/secret|123456/);
  });
});

describe('isAuditedCall', () => {
  it('accepts a listed path and refuses an unlisted one', () => {
    expect(isAuditedCall('/admin/ban-user', { user: { id: 'u-1' } }, null)).toBe(true);
    expect(isAuditedCall('/get-session', {}, null)).toBe(false);
    expect(isAuditedCall('/reset-password', { status: true }, null)).toBe(false);
  });

  it('accepts a TOTP enrolment and refuses a TOTP sign-in, without a session', () => {
    const issued: AuthChangeSession = { ...SESSION, session: { token: 'new-token' } };

    expect(isAuditedCall('/two-factor/verify-totp', { token: 'old-token' }, issued)).toBe(true);
    expect(isAuditedCall('/two-factor/verify-totp', { token: 'new-token' }, issued)).toBe(false);
  });
});

describe('findSessionTokenToRead', () => {
  it('returns the token only for the call that deletes the session it names', () => {
    expect(findSessionTokenToRead('/admin/revoke-user-session', { sessionToken: 't' })).toBe('t');
    expect(findSessionTokenToRead('/admin/revoke-user-sessions', { sessionToken: 't' })).toBe(
      undefined,
    );
    expect(findSessionTokenToRead('/admin/revoke-user-session', {})).toBeUndefined();
  });
});

describe('readsCallerBeforeCall', () => {
  it('reads the caller first only for the calls that can delete their own session', () => {
    expect(readsCallerBeforeCall('/admin/revoke-user-sessions')).toBe(true);
    expect(readsCallerBeforeCall('/admin/revoke-user-session')).toBe(true);
    // better-auth refuses removing or banning oneself, so these keep the caller's session.
    expect(readsCallerBeforeCall('/admin/remove-user')).toBe(false);
    expect(readsCallerBeforeCall('/admin/ban-user')).toBe(false);
    expect(readsCallerBeforeCall('/get-session')).toBe(false);
  });
});

describe('toPasswordResetEvent', () => {
  it('names the reset user as actor and target, with only their email', () => {
    expect(
      toPasswordResetEvent({ id: 'u-1', email: 'u@example.com', password: 'p' } as {
        id: string;
        email: string;
      }),
    ).toEqual({
      action: 'auth.password_reset',
      actorId: 'u-1',
      resourceType: 'operator',
      resourceId: 'u-1',
      metadata: { email: 'u@example.com' },
    });
  });
});
