import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The first-sign-in password change (ADR 0076): one boolean on better-auth's `auth."user"`, in the
 * library's camelCase like every other column there. `NOT NULL DEFAULT FALSE` on PostgreSQL 11+ is a
 * catalogue-only change, so no row is rewritten, and every user that exists already, a superadmin
 * seeded before this migration included, starts unflagged. `lock_timeout` turns a blocked lock into
 * a failed boot instead of a hang.
 */
export class UserMustChangePassword0020 implements MigrationInterface {
  name = '0020_user_must_change_password_2057529600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(
      'ALTER TABLE auth."user" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT FALSE',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE auth."user" DROP COLUMN "mustChangePassword"');
  }
}
