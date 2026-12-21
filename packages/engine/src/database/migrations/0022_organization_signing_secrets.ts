import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Signed outbound notifications (ADR 0078): the new per-organization signing secret table, and the
 * owning organization on every outbox row so a delivery can find its secret.
 *
 * `organization_signing_secrets` is new and empty; the engine creates each organization's secret at
 * boot. `client_webhook_outbox.organization_id` is added nullable, backfilled from the onboarding
 * and only then made NOT NULL; a row whose onboarding no longer exists cannot be resolved and is
 * deleted (the project is greenfield, so the outbox holds no history worth keeping). Runs in
 * TypeORM's one transaction; `lock_timeout` turns a blocked lock into a failed boot instead of a
 * hang.
 */
export class OrganizationSigningSecrets0022 implements MigrationInterface {
  name = '0022_organization_signing_secrets_2057702400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query(`
      CREATE TABLE organization_signing_secrets (
        id UUID NOT NULL,
        organization_id TEXT NOT NULL,
        secret JSONB NOT NULL,
        previous_secret JSONB,
        previous_expires_at TIMESTAMPTZ,
        rotated_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT pk_organization_signing_secrets PRIMARY KEY (id),
        CONSTRAINT uq_organization_signing_secrets_organization_id UNIQUE (organization_id),
        CONSTRAINT chk_organization_signing_secrets_previous CHECK ((previous_secret IS NULL) = (previous_expires_at IS NULL))
      )
    `);
    await queryRunner.query(`
      ALTER TABLE organization_signing_secrets
        ADD CONSTRAINT fk_organization_signing_secrets_organization
        FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT
    `);

    // The encryption sweep claims rows by a uuid `id`, so the table has one besides its
    // organization key; each partial index holds only a value still stored as plain JSON.
    await queryRunner.query(`
      CREATE INDEX idx_organization_signing_secrets_plaintext_secret
      ON organization_signing_secrets (id)
      WHERE NOT (secret ? '__tsh_enc')
    `);
    await queryRunner.query(`
      CREATE INDEX idx_organization_signing_secrets_plaintext_previous_secret
      ON organization_signing_secrets (id)
      WHERE NOT (previous_secret ? '__tsh_enc')
    `);

    await queryRunner.query('ALTER TABLE client_webhook_outbox ADD COLUMN organization_id TEXT');
    await queryRunner.query(`
      UPDATE client_webhook_outbox
        SET organization_id = onboardings.organization_id
        FROM onboardings
        WHERE onboardings.id = client_webhook_outbox.onboarding_id
    `);
    await queryRunner.query('DELETE FROM client_webhook_outbox WHERE organization_id IS NULL');
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox ALTER COLUMN organization_id SET NOT NULL',
    );
    await queryRunner.query(`
      ALTER TABLE client_webhook_outbox
        ADD CONSTRAINT fk_client_webhook_outbox_organization
        FOREIGN KEY (organization_id) REFERENCES auth."organization" (id) ON DELETE RESTRICT
    `);
    await queryRunner.query(
      'CREATE INDEX idx_client_webhook_outbox_organization_id ON client_webhook_outbox (organization_id)',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);

    await queryRunner.query('DROP INDEX IF EXISTS idx_client_webhook_outbox_organization_id');
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP CONSTRAINT IF EXISTS fk_client_webhook_outbox_organization',
    );
    await queryRunner.query(
      'ALTER TABLE client_webhook_outbox DROP COLUMN IF EXISTS organization_id',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_organization_signing_secrets_plaintext_previous_secret',
    );
    await queryRunner.query(
      'DROP INDEX IF EXISTS idx_organization_signing_secrets_plaintext_secret',
    );
    await queryRunner.query('DROP TABLE IF EXISTS organization_signing_secrets');
  }
}
