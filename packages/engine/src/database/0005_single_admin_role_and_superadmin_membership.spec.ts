import { OrganizationOwnership0004 } from './migrations/0004_organization_ownership';
import { SingleAdminRoleAndSuperadminMembership0005 } from './migrations/0005_single_admin_role_and_superadmin_membership';

// Sits beside the migrations directory: the migrations glob loads every file there as a migration.

const normalize = (sql: string): string => sql.replace(/\s+/g, ' ').trim();

const runMigration = async (direction: 'up' | 'down'): Promise<string[]> => {
  const query = jest.fn<Promise<unknown>, [string]>(async () => undefined);

  await new SingleAdminRoleAndSuperadminMembership0005()[direction]({ query } as never);

  return query.mock.calls.map(([sql]) => normalize(sql));
};

const timestampOf = (name: string): number => Number(name.slice(-13));

describe('0005_single_admin_role_and_superadmin_membership', () => {
  it('is named for TypeORM to run it after 0004', () => {
    const { name } = new SingleAdminRoleAndSuperadminMembership0005();

    expect(SingleAdminRoleAndSuperadminMembership0005.name).toMatch(/0005$/);
    expect(name).toMatch(/^0005_single_admin_role_and_superadmin_membership_\d{13}$/);
    expect(timestampOf(name)).toBeGreaterThan(timestampOf(new OrganizationOwnership0004().name));
  });

  it('adds the two membership columns and rewrites owner to admin and member to manager in member and invitation', async () => {
    const statements = await runMigration('up');

    expect(statements).toEqual([
      'ALTER TABLE auth."member" ADD COLUMN "superadminGrant" BOOLEAN NOT NULL DEFAULT false',
      'ALTER TABLE auth."member" ADD COLUMN "roleBeforeGrant" TEXT',
      `UPDATE auth."member" SET "role" = 'admin' WHERE "role" = 'owner'`,
      `UPDATE auth."invitation" SET "role" = 'admin' WHERE "role" = 'owner'`,
      `UPDATE auth."member" SET "role" = 'manager' WHERE "role" = 'member'`,
      `UPDATE auth."invitation" SET "role" = 'manager' WHERE "role" = 'member'`,
    ]);
  });

  it('drops the two columns on the way down', async () => {
    expect(await runMigration('down')).toEqual([
      'ALTER TABLE auth."member" DROP COLUMN "roleBeforeGrant"',
      'ALTER TABLE auth."member" DROP COLUMN "superadminGrant"',
    ]);
  });
});
