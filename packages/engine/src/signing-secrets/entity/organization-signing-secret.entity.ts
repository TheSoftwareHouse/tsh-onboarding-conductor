import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { createEncryptedJsonTransformer } from '../../encryption/encrypted-json.transformer';
import { OrganizationEntity } from '../../organizations/entity/organization.entity';

/**
 * An organization's outbound signing secret (ADR 0078). One row per organization (`organization_id` is unique).
 *
 * The value is stored encrypted (ADR 0068) rather than hashed: the Conductor must sign every
 * delivery with it, so it has to be recoverable. `previousSecret` keeps the secret before the last
 * rotation until `previousExpiresAt`, so receivers can switch over without dropping deliveries.
 */
@Entity({ name: 'organization_signing_secrets' })
export class OrganizationSigningSecretEntity {
  /** A surrogate key: the encryption sweep claims and moves rows by a uuid `id`. */
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'text' })
  organizationId!: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'organization_id',
    foreignKeyConstraintName: 'fk_organization_signing_secrets_organization',
  })
  organization!: OrganizationEntity;

  @Column({
    type: 'jsonb',
    transformer: createEncryptedJsonTransformer('organization_signing_secrets.secret'),
  })
  secret!: string;

  @Column({
    name: 'previous_secret',
    type: 'jsonb',
    nullable: true,
    transformer: createEncryptedJsonTransformer('organization_signing_secrets.previous_secret'),
  })
  previousSecret!: string | null;

  @Column({ name: 'previous_expires_at', type: 'timestamptz', nullable: true })
  previousExpiresAt!: Date | null;

  @Column({ name: 'rotated_at', type: 'timestamptz', nullable: true })
  rotatedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
