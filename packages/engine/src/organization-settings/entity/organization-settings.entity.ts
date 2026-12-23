import { Column, Entity, JoinColumn, ManyToOne, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { OrganizationEntity } from '../../organizations/entity/organization.entity';
import { LocalRecord } from '../domain/local-record';

/**
 * An organization's settings (ADR 0065). One row per organization; an organization without a row
 * reads as the default, so a row exists only after the first write.
 */
@Entity({ name: 'organization_settings' })
export class OrganizationSettingsEntity {
  @PrimaryColumn({ name: 'organization_id', type: 'text' })
  organizationId!: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'organization_id',
    foreignKeyConstraintName: 'fk_organization_settings_organization',
  })
  organization!: OrganizationEntity;

  @Column({ name: 'local_record', type: 'text' })
  localRecord!: LocalRecord;

  /** Where events no workflow triggered are sent (ADR 0080); null means no address is set. */
  @Column({ name: 'general_notification_url', type: 'text', nullable: true })
  generalNotificationUrl!: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
