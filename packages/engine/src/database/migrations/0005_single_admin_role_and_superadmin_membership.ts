import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `owner` is merged into `admin`, `member` is renamed `manager` (in `auth."member"` and `auth."invitation"`), and `auth."member"` gains the two columns that mark a membership
 * the platform's super admin role granted (declared to better-auth as member `additionalFields`).
 */
export class SingleAdminRoleAndSuperadminMembership0005 implements MigrationInterface {
  name = '0005_single_admin_role_and_superadmin_membership_2056233600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE auth."member" ADD COLUMN "superadminGrant" BOOLEAN NOT NULL DEFAULT false',
    );
    await queryRunner.query('ALTER TABLE auth."member" ADD COLUMN "roleBeforeGrant" TEXT');
    await queryRunner.query(`UPDATE auth."member" SET "role" = 'admin' WHERE "role" = 'owner'`);
    await queryRunner.query(`UPDATE auth."invitation" SET "role" = 'admin' WHERE "role" = 'owner'`);
    await queryRunner.query(`UPDATE auth."member" SET "role" = 'manager' WHERE "role" = 'member'`);
    await queryRunner.query(
      `UPDATE auth."invitation" SET "role" = 'manager' WHERE "role" = 'member'`,
    );
  }

  // The rewritten `owner` and `member` roles are not restored: they are `admin` and `manager` rows now.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE auth."member" DROP COLUMN "roleBeforeGrant"');
    await queryRunner.query('ALTER TABLE auth."member" DROP COLUMN "superadminGrant"');
  }
}
