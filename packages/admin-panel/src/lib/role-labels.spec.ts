import { describe, expect, it } from 'vitest';
import { ORGANIZATION_ROLES } from '@/api/organization/organization';
import { PLATFORM_ROLES } from '@/api/platform/platform';
import { ORGANIZATION_ROLE_LABELS, PLATFORM_ROLE_LABELS, toRoleItems } from '@/lib/role-labels';

describe('role labels', () => {
  it('names the organization roles Admin and Manager', () => {
    expect(toRoleItems(ORGANIZATION_ROLES, ORGANIZATION_ROLE_LABELS)).toEqual([
      { value: 'admin', label: 'Admin' },
      { value: 'manager', label: 'Manager' },
    ]);
  });

  it('names the platform roles User and Super admin', () => {
    expect(toRoleItems(PLATFORM_ROLES, PLATFORM_ROLE_LABELS)).toEqual([
      { value: 'user', label: 'User' },
      { value: 'superadmin', label: 'Super admin' },
    ]);
  });
});
