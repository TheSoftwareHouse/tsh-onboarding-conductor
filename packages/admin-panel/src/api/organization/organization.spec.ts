import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/services/api/api-error';
import {
  fetchActiveOrganization,
  inviteMember,
  removeMember,
  renameOrganization,
  signUpInvitee,
} from './organization';

const {
  mockedGetFullOrganization,
  mockedInviteMember,
  mockedRemoveMember,
  mockedSignUpEmail,
  mockedUpdate,
} = vi.hoisted(() => ({
  mockedSignUpEmail: vi.fn(),
  mockedGetFullOrganization: vi.fn(),
  mockedInviteMember: vi.fn(),
  mockedRemoveMember: vi.fn(),
  mockedUpdate: vi.fn(),
}));

vi.mock('@/services/auth/auth-client', () => ({
  authClient: {
    signUp: { email: mockedSignUpEmail },
    organization: {
      getFullOrganization: mockedGetFullOrganization,
      inviteMember: mockedInviteMember,
      removeMember: mockedRemoveMember,
      update: mockedUpdate,
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

describe('organization', () => {
  it('returns the data of a successful call', async () => {
    mockedInviteMember.mockResolvedValue({ data: { id: 'inv-1' }, error: null });

    await expect(inviteMember('a@tsh.io', 'manager')).resolves.toEqual({ id: 'inv-1' });
    expect(mockedInviteMember).toHaveBeenCalledWith({ email: 'a@tsh.io', role: 'manager' });
  });

  it('turns a refusal into an ApiError carrying its status and code', async () => {
    mockedRemoveMember.mockResolvedValue({
      data: null,
      error: { message: 'Not allowed', status: 403, code: 'ADMIN_PERMISSION_MISSING' },
    });

    const failure = await removeMember('m-1').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({
      message: 'Not allowed',
      status: 403,
      code: 'ADMIN_PERMISSION_MISSING',
    });
  });

  it('renames the organization with the new name', async () => {
    mockedUpdate.mockResolvedValue({ data: { id: 'org-1', name: 'Acme' }, error: null });

    await expect(renameOrganization('org-1', 'Acme')).resolves.toEqual({
      id: 'org-1',
      name: 'Acme',
    });
    expect(mockedUpdate).toHaveBeenCalledWith({ organizationId: 'org-1', data: { name: 'Acme' } });
  });

  it('turns a refused rename into an ApiError', async () => {
    mockedUpdate.mockResolvedValue({ data: null, error: { status: 403, code: 'FORBIDDEN' } });

    await expect(renameOrganization('org-1', 'Acme')).rejects.toMatchObject({
      message: 'Unable to rename the organization.',
      status: 403,
    });
  });

  it('reads no organization as null, not as a failure', async () => {
    mockedGetFullOrganization.mockResolvedValue({ data: null, error: null });

    await expect(fetchActiveOrganization()).resolves.toBeNull();
  });

  it('turns a failed organization read into an ApiError', async () => {
    mockedGetFullOrganization.mockResolvedValue({
      data: null,
      error: { status: 403, code: 'FORBIDDEN' },
    });

    await expect(fetchActiveOrganization()).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
    });
  });

  it('sends the invitation id with the sign-up, which the engine requires', async () => {
    mockedSignUpEmail.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
    const values = {
      name: 'Ann',
      email: 'a@tsh.io',
      password: 'password-1',
      invitationId: 'inv-1',
    };

    await signUpInvitee(values);

    expect(mockedSignUpEmail).toHaveBeenCalledWith(values);
  });
});
