import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The provider verification a KYC park opened, kept after the park is released: one nullable jsonb
 * column on `onboardings`. A nullable column with no default is a catalogue-only change, so no row
 * is rewritten by the `ALTER`.
 *
 * An onboarding parked during the deploy holds its reference only in `pending_connector`, which
 * the release of the park replaces, so the backfill copies it now, by the same rule the engine
 * applies to a fresh park: any park carrying a `providerReference`. It touches only parked rows.
 * An onboarding whose park was released before the deploy has nothing left to copy and stays
 * without a reference.
 *
 * `lock_timeout` turns a blocked lock into a failed boot instead of a hang.
 */
export class OnboardingsVerificationReference0021 implements MigrationInterface {
  name = '0021_onboardings_verification_reference_2057616000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query('ALTER TABLE onboardings ADD COLUMN verification_reference JSONB');
    await queryRunner.query(`
      UPDATE onboardings
      SET verification_reference = jsonb_build_object(
        'connectorId', pending_connector->'connectorId',
        'providerReference', pending_connector->'providerReference')
      WHERE pending_connector ? 'providerReference'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('ALTER TABLE onboardings DROP COLUMN verification_reference');
  }
}
