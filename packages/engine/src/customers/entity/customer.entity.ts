import { Column, CreateDateColumn, Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import type { DocumentExpiry } from '@tsh/ddl-schema';
import { createEncryptedJsonTransformer } from '../../encryption/encrypted-json.transformer';
import { OrganizationEntity } from '../../organizations/entity/organization.entity';

/** A customer of an organization (ADR 0057). `externalId` is unique within the organization. */
@Entity({ name: 'customers' })
export class CustomerEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'text' })
  organizationId!: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'organization_id',
    foreignKeyConstraintName: 'fk_customers_organization',
  })
  organization!: OrganizationEntity;

  @Column({ name: 'external_id', type: 'varchar', length: 255, nullable: true })
  externalId!: string | null;

  /** The nearest identity-document expiry, kept for good (ADR 0070). Encrypted like `context`. */
  @Column({
    name: 'document_expiry',
    type: 'jsonb',
    nullable: true,
    transformer: createEncryptedJsonTransformer('customers.document_expiry'),
  })
  documentExpiry!: DocumentExpiry | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
