import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AppMode } from '../config/app.config';
import { ENGINE_ACTOR_ID } from '../encryption/encryption-key-ring.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import type { OrganizationSigningSecretEntity } from './entity/organization-signing-secret.entity';
import { SigningSecretsRepository } from './signing-secrets.repository';

export const SIGNING_SECRET_PREFIX = 'whsec_';
const SIGNING_SECRET_BYTES = 32;
const MILLISECONDS_PER_HOUR = 3_600_000;

/** What an admin may read about the secret without revealing it. */
export type SigningSecretMetadata = {
  createdAt: Date;
  rotatedAt: Date | null;
  previousExpiresAt: Date | null;
};

export type RevealedSigningSecret = { secret: string; previousExpiresAt: Date | null };

/**
 * The default organization's outbound signing secret (ADR 0078): created by the engine, read by an
 * admin, rotated with a window in which the previous secret still signs.
 */
@Injectable()
export class SigningSecretsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SigningSecretsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly repository: SigningSecretsRepository,
    private readonly organizationsRepository: OrganizationsRepository,
    private readonly auditService: AuditService,
    private readonly configService: ConfigService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    // A worker-only process runs no migrations, so the table may not exist yet.
    if (this.configService.get<AppMode>('MODE') === AppMode.WORKER_ONLY) {
      return;
    }

    await this.provision();
  }

  /** Gives every organization without one a secret, in one transaction, and audits each creation. */
  async provision(): Promise<void> {
    const created = await this.dataSource.transaction(async (manager) => {
      await this.repository.lock(manager);

      const organizationIds = await this.repository.findOrganizationIdsWithoutSecret(manager);

      for (const organizationId of organizationIds) {
        await this.repository.insert(manager, organizationId, this.generateSecret());
      }

      return organizationIds;
    });

    for (const organizationId of created) {
      await this.auditCreated(organizationId);
    }

    if (created.length > 0) {
      this.logger.log(`Created signing secrets for ${created.length} organization(s)`);
    }
  }

  /** The organization's secret row, created on the spot when missing, so a delivery is never unsigned. */
  async getOrCreateCurrent(organizationId: string): Promise<OrganizationSigningSecretEntity> {
    const existing = await this.repository.findByOrganizationId(
      this.dataSource.manager,
      organizationId,
    );

    if (existing) {
      return existing;
    }

    const { row, created } = await this.dataSource.transaction((manager) =>
      this.ensure(manager, organizationId),
    );

    if (created) {
      await this.auditCreated(organizationId);
    }

    return row;
  }

  async getMetadata(): Promise<SigningSecretMetadata> {
    const row = await this.getOrCreateDefault();

    return {
      createdAt: row.createdAt,
      rotatedAt: row.rotatedAt,
      previousExpiresAt: this.openWindowEnd(row),
    };
  }

  /** Returns the value and audits that an admin saw it. */
  async reveal(actorId: string): Promise<RevealedSigningSecret> {
    const row = await this.getOrCreateDefault();
    const previousExpiresAt = this.openWindowEnd(row);

    await this.auditService.logSigningSecret(this.dataSource, {
      action: 'signing_secret.revealed',
      actorId,
      resourceId: row.organizationId,
      metadata: this.windowMetadata(previousExpiresAt),
    });

    return { secret: row.secret, previousExpiresAt };
  }

  /**
   * Replaces the secret and keeps the old one as `previousSecret` until the window ends. Rotating
   * again inside a window drops the oldest secret. Audits after the write commits.
   */
  async rotate(actorId: string): Promise<SigningSecretMetadata> {
    const { row, created } = await this.dataSource.transaction(async (manager) => {
      const organizationId = await this.organizationsRepository.getDefaultId(manager);
      const ensured = await this.ensure(manager, organizationId);
      const now = new Date();
      const windowHours = this.configService.getOrThrow<number>(
        'SIGNING_SECRET_ROTATION_WINDOW_HOURS',
      );
      const rotated = await this.repository.rotate(
        manager,
        ensured.row,
        this.generateSecret(),
        now,
        new Date(now.getTime() + windowHours * MILLISECONDS_PER_HOUR),
      );

      return { row: rotated, created: ensured.created };
    });

    if (created) {
      await this.auditCreated(row.organizationId);
    }

    await this.auditService.logSigningSecret(this.dataSource, {
      action: 'signing_secret.rotated',
      actorId,
      resourceId: row.organizationId,
      metadata: this.windowMetadata(row.previousExpiresAt),
    });

    return {
      createdAt: row.createdAt,
      rotatedAt: row.rotatedAt,
      previousExpiresAt: row.previousExpiresAt,
    };
  }

  private async getOrCreateDefault(): Promise<OrganizationSigningSecretEntity> {
    const organizationId = await this.organizationsRepository.getDefaultId(this.dataSource.manager);

    return this.getOrCreateCurrent(organizationId);
  }

  /** Finds the row under the lock, inserting it when missing. */
  private async ensure(
    manager: EntityManager,
    organizationId: string,
  ): Promise<{ row: OrganizationSigningSecretEntity; created: boolean }> {
    await this.repository.lock(manager);

    const existing = await this.repository.findByOrganizationId(manager, organizationId);

    if (existing) {
      return { row: existing, created: false };
    }

    const row = await this.repository.insert(manager, organizationId, this.generateSecret());

    return { row, created: true };
  }

  /** The end of the rotation window while it is open, otherwise `null`. */
  private openWindowEnd(row: OrganizationSigningSecretEntity): Date | null {
    return row.previousExpiresAt !== null && row.previousExpiresAt > new Date()
      ? row.previousExpiresAt
      : null;
  }

  private windowMetadata(previousExpiresAt: Date | null): { previousExpiresAt?: string } {
    return previousExpiresAt === null ? {} : { previousExpiresAt: previousExpiresAt.toISOString() };
  }

  private async auditCreated(organizationId: string): Promise<void> {
    await this.auditService.logSigningSecret(this.dataSource, {
      action: 'signing_secret.created',
      actorId: ENGINE_ACTOR_ID,
      resourceId: organizationId,
      metadata: {},
    });
  }

  private generateSecret(): string {
    return `${SIGNING_SECRET_PREFIX}${randomBytes(SIGNING_SECRET_BYTES).toString('base64')}`;
  }
}
