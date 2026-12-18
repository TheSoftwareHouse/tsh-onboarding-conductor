import type { DocumentExpiry, WorkflowStatus } from '@tsh/ddl-schema';
import type { NormalizedWorkflowTransition } from '@tsh/ddl-schema';
import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import {
  NOT_ACCEPTED_AGREEMENT_STATUS,
  type OnboardingAgreementStatus,
} from '../../agreements/agreement.types';
import { type ConnectorRejectionReason } from '../../connectors/ports/connector-execution.port';
import type { ConnectorPendingExecution } from '../../connectors/ports/connector-execution-result';
import { BusinessEntity } from '../../businesses/entity/business.entity';
import { CustomerEntity } from '../../customers/entity/customer.entity';
import { OrganizationEntity } from '../../organizations/entity/organization.entity';
import { WorkflowVersionEntity } from '../../workflows/entity/workflow-version.entity';
import { OnboardingAgreementEntity } from './onboarding-agreement.entity';
import { createEncryptedJsonTransformer } from '../../encryption/encrypted-json.transformer';
import { OnboardingAgreementStatusView } from './onboarding-agreement-status.view';
import { OnboardingDocumentEntity } from './onboarding-document.entity';

type OnboardingContext = Record<string, unknown>;

type OnboardingPreMutationWebhookSnapshot = Readonly<{
  status: WorkflowStatus;
  currentStep: string | null;
  completedAt: Date | null;
}>;

@Entity({ name: 'onboardings' })
export class OnboardingEntity {
  #lifecycleTakenTransition?: NormalizedWorkflowTransition;
  #preMutationWebhookSnapshot?: OnboardingPreMutationWebhookSnapshot;

  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'text' })
  organizationId!: string;

  @ManyToOne(() => OrganizationEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'organization_id',
    foreignKeyConstraintName: 'fk_onboardings_organization',
  })
  organization!: OrganizationEntity;

  @Column({ name: 'customer_id', type: 'uuid', nullable: true })
  customerId!: string | null;

  @ManyToOne(() => CustomerEntity, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_onboardings_customer',
  })
  customer!: CustomerEntity | null;

  @Column({ name: 'customer_external_id', type: 'varchar', length: 255, nullable: true })
  customerExternalId!: string | null;

  @Column({ name: 'business_id', type: 'uuid', nullable: true })
  businessId!: string | null;

  @ManyToOne(() => BusinessEntity, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({
    name: 'business_id',
    foreignKeyConstraintName: 'fk_onboardings_business',
  })
  business!: BusinessEntity | null;

  @Column({ name: 'business_external_id', type: 'varchar', length: 255, nullable: true })
  businessExternalId!: string | null;

  @Column({ name: 'workflow_version_id', type: 'uuid' })
  workflowVersionId!: string;

  @ManyToOne(() => WorkflowVersionEntity, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'workflow_version_id',
    foreignKeyConstraintName: 'fk_onboardings_workflow_version',
  })
  workflowVersion!: WorkflowVersionEntity;

  @Column({ type: 'varchar', length: 32 })
  status!: WorkflowStatus;

  @Column({
    name: 'current_step',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  currentStep!: string | null;

  /**
   * Holds an `EncryptedJsonEnvelope` (still a jsonb object, so `chk_onboardings_context_object`
   * is unaffected), or plain JSON on a row written before encryption became mandatory and not yet
   * reached by the sweep (ADR 0068). The transformer encrypts at write time via
   * `requireEncryptionPort()`, and reads either form back.
   */
  @Column({
    type: 'jsonb',
    default: () => "'{}'::jsonb",
    transformer: createEncryptedJsonTransformer('onboardings.context'),
  })
  context!: OnboardingContext;

  /** The expiry an approved KYC verdict reported, waiting for the customer (ADR 0070). */
  @Column({
    name: 'document_expiry',
    type: 'jsonb',
    nullable: true,
    transformer: createEncryptedJsonTransformer('onboardings.document_expiry'),
  })
  documentExpiry!: DocumentExpiry | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ name: 'local_record_dropped_at', type: 'timestamptz', nullable: true })
  localRecordDroppedAt!: Date | null;

  @Column({ name: 'rejection_reason', type: 'varchar', length: 100, nullable: true })
  rejectionReason!: ConnectorRejectionReason | null;

  /**
   * The connector the onboarding is parked on while it awaits an asynchronous callback, so a
   * callback still resolves the provider the park happened on after an operator switches the
   * step's connector. Plain jsonb, not encrypted: the callback resolver reads it without the
   * encryption port, and it holds a connector id, a step slot and a provider reference — no
   * applicant data. `null` whenever the onboarding is not parked.
   */
  @Column({ name: 'pending_connector', type: 'jsonb', nullable: true })
  pendingConnector!: ConnectorPendingExecution | null;

  /**
   * The provider verification the last KYC park opened, kept so the provider's current detail
   * stays reachable after the park is released. Plain jsonb, not encrypted: it holds a connector id
   * and the provider's opaque reference, no applicant data. Never cleared: only a fresh park
   * carrying a provider reference writes it, and no release, decision or switch removes it.
   */
  @Column({ name: 'verification_reference', type: 'jsonb', nullable: true })
  verificationReference!: { connectorId: string; providerReference: string } | null;

  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  scores!: Record<string, number>;

  @OneToMany(() => OnboardingDocumentEntity, (document) => document.onboarding)
  documents!: OnboardingDocumentEntity[];

  @OneToMany(() => OnboardingAgreementEntity, (agreement) => agreement.onboarding)
  agreements!: OnboardingAgreementEntity[];

  /**
   * The derived agreement status, mapped in by the reads that join
   * `onboarding_agreement_statuses`. Not a column: the view computes it, nothing stores it, and
   * an onboarding holding no links at all produces no row there — which is why every reader goes
   * through `getAgreementStatus()` rather than touching this directly.
   */
  agreementStatusView?: OnboardingAgreementStatusView;

  isCompleted(): boolean {
    return this.completedAt !== null;
  }

  isApproved(): boolean {
    return this.status === 'approved';
  }

  isRejected(): boolean {
    return this.status === 'rejected';
  }

  /**
   * Whether the row still waits on the very attempt a callback was computed for. `connectorName`
   * and `parkedAt` are not identity, so they are left out of the comparison.
   */
  isParkedOn(expected: ConnectorPendingExecution): boolean {
    const pending = this.pendingConnector;

    return (
      pending !== null &&
      pending.connectorId === expected.connectorId &&
      pending.connectorOrder === expected.connectorOrder &&
      pending.providerReference === expected.providerReference
    );
  }

  getAgreementStatus(): OnboardingAgreementStatus {
    return this.agreementStatusView?.agreementStatus ?? NOT_ACCEPTED_AGREEMENT_STATUS;
  }

  getWorkflowKey(): string {
    return this.workflowVersion.workflow.key;
  }

  getWorkflowVersionNumber(): number {
    return this.workflowVersion.version;
  }

  setLifecycleTakenTransition(transition: NormalizedWorkflowTransition | undefined): void {
    this.#lifecycleTakenTransition = transition;
  }

  getLifecycleTakenTransition(): NormalizedWorkflowTransition | undefined {
    return this.#lifecycleTakenTransition;
  }

  capturePreMutationWebhookSnapshot(): void {
    this.#preMutationWebhookSnapshot = {
      status: this.status,
      currentStep: this.currentStep,
      completedAt: this.completedAt,
    };
  }

  getPreMutationWebhookSnapshot(): OnboardingPreMutationWebhookSnapshot {
    return (
      this.#preMutationWebhookSnapshot ?? {
        status: this.status,
        currentStep: this.currentStep,
        completedAt: this.completedAt,
      }
    );
  }
}
