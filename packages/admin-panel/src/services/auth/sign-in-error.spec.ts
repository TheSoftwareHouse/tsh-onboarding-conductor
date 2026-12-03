import { describe, expect, it } from 'vitest';
import { signInErrorMessage } from '@/services/auth/sign-in-error';

describe('signInErrorMessage', () => {
  it('tells a user with no organization to ask for an invitation', () => {
    expect(
      signInErrorMessage(
        {
          code: 'NO_ORGANIZATION_ACCESS',
          message: 'Your account has no access to any organization.',
        },
        'Sign-in failed.',
      ),
    ).toBe('Your account has no access to any organization. Ask an administrator to invite you.');
  });

  it('keeps the engine message for any other code', () => {
    expect(signInErrorMessage({ code: 'INVALID', message: 'Invalid email or password' }, 'x')).toBe(
      'Invalid email or password',
    );
  });

  it('falls back when there is no message', () => {
    expect(signInErrorMessage({}, 'Sign-in failed.')).toBe('Sign-in failed.');
  });
});
