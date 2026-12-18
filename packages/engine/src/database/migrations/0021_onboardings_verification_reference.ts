import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The provider verification a KYC park opened, kept after the park is released: one nullable jsonb
 * column on `onboardings`. A nullable column with no default is a catalogue-only change, so no row
 * is rewritten, and every onboarding that exists already starts without a reference.
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class OnboardingsVerificationReference0021 implements MigrationInterface {
  name = '0021_onboardings_verification_reference_2057616000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN verification_reference JSONB');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN verification_reference');
  }
}
