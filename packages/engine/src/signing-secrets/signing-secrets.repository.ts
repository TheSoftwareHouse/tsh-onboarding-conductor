import { EntityManager } from 'typeorm';
import { generateUuidV7 } from '../utils/uuid.util';
import { OrganizationSigningSecretEntity } from './entity/organization-signing-secret.entity';

const PROVISIONING_LOCK_KEY = 'signing_secrets.provisioning';

/** Moves organizations' signing secrets in and out of Postgres. */
export class SigningSecretsRepository {
  /**
   * Serializes every creation and rotation of a signing secret for the rest of the calling
   * transaction: replicas booting together, a delivery meeting a missing row, and an admin
   * rotating. Transaction-scoped, so Postgres releases it on commit or rollback.
   */
  async lock(manager: EntityManager): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [PROVISIONING_LOCK_KEY]);
  }

  async findByOrganizationId(
    manager: EntityManager,
    organizationId: string,
  ): Promise<OrganizationSigningSecretEntity | null> {
    return manager
      .getRepository(OrganizationSigningSecretEntity)
      .findOne({ where: { organizationId } });
  }

  /** Every organization that has no secret yet. */
  async findOrganizationIdsWithoutSecret(manager: EntityManager): Promise<string[]> {
    const rows = await manager.query<{ id: string }[]>(
      `SELECT o.id FROM auth."organization" o
       WHERE NOT EXISTS (
         SELECT 1 FROM organization_signing_secrets s WHERE s.organization_id = o.id
       )`,
    );

    return rows.map((row) => row.id);
  }

  /** Stores the organization's first secret. Call under {@link lock}, after checking none exists. */
  async insert(
    manager: EntityManager,
    organizationId: string,
    secret: string,
  ): Promise<OrganizationSigningSecretEntity> {
    const repository = manager.getRepository(OrganizationSigningSecretEntity);

    return repository.save(
      repository.create({
        id: generateUuidV7(),
        organizationId,
        secret,
        previousSecret: null,
        previousExpiresAt: null,
        rotatedAt: null,
      }),
    );
  }

  /** Keeps the current secret as the previous one until `previousExpiresAt`, and installs `secret`. */
  async rotate(
    manager: EntityManager,
    row: OrganizationSigningSecretEntity,
    secret: string,
    rotatedAt: Date,
    previousExpiresAt: Date,
  ): Promise<OrganizationSigningSecretEntity> {
    const previousSecret = row.secret;

    await manager
      .getRepository(OrganizationSigningSecretEntity)
      .update({ id: row.id }, { secret, previousSecret, previousExpiresAt, rotatedAt });

    return Object.assign(row, { secret, previousSecret, previousExpiresAt, rotatedAt });
  }
}
