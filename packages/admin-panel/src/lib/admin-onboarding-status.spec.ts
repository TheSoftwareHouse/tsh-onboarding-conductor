import { describe, expect, it } from 'vitest';
import {
  describeAdminOnboardingStatus,
  describeAdminOnboardingStatusTone,
} from './admin-onboarding-status';

describe('describeAdminOnboardingStatus', () => {
  it('labels a known status', () => {
    expect(describeAdminOnboardingStatus('awaiting_manual_review')).toBe('Awaiting manual review');
  });

  it('falls back to the raw value for an unknown status', () => {
    expect(describeAdminOnboardingStatus('pending_review')).toBe('pending_review');
  });
});

describe('describeAdminOnboardingStatusTone', () => {
  it.each([
    ['awaiting_user', 'progress'],
    ['awaiting_manual_review', 'review'],
    ['approved', 'success'],
    ['rejected', 'failure'],
    ['invalid', 'failure'],
  ] as const)('maps %s to %s', (status, tone) => {
    expect(describeAdminOnboardingStatusTone(status)).toBe(tone);
  });

  it('falls back to progress for an unknown status', () => {
    expect(describeAdminOnboardingStatusTone('pending_review')).toBe('progress');
  });
});
