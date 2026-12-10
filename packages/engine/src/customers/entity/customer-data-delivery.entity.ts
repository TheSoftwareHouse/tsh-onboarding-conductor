import type { LocalRecord } from '@tsh/ddl-schema';
import { Column, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { OnboardingEntity } from '../../onboardings/entity/onboarding.entity';
import { OrganizationEntity } from '../../organizations/entity/organization.entity';
import { CustomerEntity } from './customer.entity';

/**
 * One acknowledged delivery of a customer's data to the client's system (ADR 0064). Written in the
 * submit transaction of the step that sent it; a failed delivery leaves no row.
 */
@Entity({ name: 'customer_data_deliveries' })
@Index('idx_customer_data_deliveries_customer_delivered_at', ['customerId', 'deliveredAt'])
export class CustomerDataDeliveryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'onboarding_id', type: 'uuid' })
  onboardingId!: string;

  @ManyToOne(() => OnboardingEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'onboarding_id',
    foreignKeyConstraintName: 'fk_customer_data_deliveries_onboarding',
  })
  onboarding!: OnboardingEntity;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId!: string;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_customer_data_deliveries_customer',
  })
  customer!: CustomerEntity;

  @Column({ name: 'organization_id', type: 'text' })
  organizationId!: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'organization_id',
    foreignKeyConstraintName: 'fk_customer_data_deliveries_organization',
  })
  organization!: OrganizationEntity;

  @Column({ name: 'step_name', type: 'text' })
  stepName!: string;

  @Column({ name: 'connector_id', type: 'text' })
  connectorId!: string;

  @Column({ name: 'connector_name', type: 'text' })
  connectorName!: string;

  @Column({ name: 'delivered_at', type: 'timestamptz' })
  deliveredAt!: Date;

  @Column({ name: 'local_record', type: 'text', default: 'full' })
  localRecord!: LocalRecord;
}
