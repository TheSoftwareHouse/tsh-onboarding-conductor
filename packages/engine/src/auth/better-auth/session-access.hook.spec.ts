import { judgeSessionCreation, type SessionAccessLookups } from './session-access.hook';
import type { InvitationRecord } from './invite-only.hook';

const NOW = new Date('2026-01-10T12:00:00Z');
const FUTURE = new Date('2026-01-11T12:00:00Z');
const PAST = new Date('2026-01-09T12:00:00Z');

const ATTEMPT = { userId: 'u1', hasRequest: true };

function lookups(
  overrides: {
    role?: string | null;
    user?: boolean;
    member?: boolean;
    invitations?: InvitationRecord[];
  } = {},
) {
  return {
    findSessionUser: jest
      .fn()
      .mockResolvedValue(
        overrides.user === false ? null : { email: 'a@x.io', role: overrides.role ?? 'user' },
      ),
    hasMembership: jest.fn().mockResolvedValue(overrides.member ?? false),
    findInvitations: jest.fn().mockResolvedValue(overrides.invitations ?? []),
  } satisfies SessionAccessLookups;
}

const invitation = (status: string, expiresAt: Date): InvitationRecord => ({
  id: 'inv-1',
  status,
  expiresAt,
});

describe('judgeSessionCreation', () => {
  it('allows a server-side creation without looking anything up', async () => {
    const l = lookups();

    await expect(judgeSessionCreation({ ...ATTEMPT, hasRequest: false }, l, NOW)).resolves.toBe(
      true,
    );
    expect(l.findSessionUser).not.toHaveBeenCalled();
  });

  it('allows a super admin with no membership', async () => {
    await expect(
      judgeSessionCreation(ATTEMPT, lookups({ role: 'user,superadmin' }), NOW),
    ).resolves.toBe(true);
  });

  it('allows a user with a membership', async () => {
    await expect(judgeSessionCreation(ATTEMPT, lookups({ member: true }), NOW)).resolves.toBe(true);
  });

  it('allows a user with no membership and a pending invitation', async () => {
    const l = lookups({ invitations: [invitation('pending', FUTURE)] });

    await expect(judgeSessionCreation(ATTEMPT, l, NOW)).resolves.toBe(true);
    expect(l.findInvitations).toHaveBeenCalledWith('a@x.io');
  });

  it.each([
    ['expired', invitation('pending', PAST)],
    ['accepted', invitation('accepted', FUTURE)],
  ])('refuses a user with no membership and an %s invitation', async (_name, held) => {
    await expect(
      judgeSessionCreation(ATTEMPT, lookups({ invitations: [held] }), NOW),
    ).resolves.toBe(false);
  });

  it('refuses a user with no membership and no invitation', async () => {
    await expect(judgeSessionCreation(ATTEMPT, lookups(), NOW)).resolves.toBe(false);
  });

  it('refuses a session for a user that does not exist', async () => {
    await expect(judgeSessionCreation(ATTEMPT, lookups({ user: false }), NOW)).resolves.toBe(false);
  });
});
