import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AgreementsService } from '../agreements/agreements.service';
import { AgreementVersionEntity } from '../agreements/entity/agreement-version.entity';
import { AgreementNotFoundException } from '../agreements/errors/agreement-not-found.exception';
import { AgreementNotPublishedException } from '../agreements/errors/agreement-not-published.exception';
import type { CustomerDataDelivery } from '../connectors/ports/customer-data-delivery';
import { CustomerDataDeliveriesRepository } from '../customers/customer-data-deliveries.repository';
import { CustomersRepository } from '../customers/customers.repository';
import { CustomerExternalIdTakenError } from '../customers/errors/customer-external-id-taken.error';
import { CustomerExternalIdNotAcceptedException } from './errors/customer-external-id-not-accepted.exception';
import { CustomerExternalIdTakenException } from './errors/customer-external-id-taken.exception';
import { CustomerIdNotAcceptedException } from './errors/customer-id-not-accepted.exception';
import { CustomerIdRequiredException } from './errors/customer-id-required.exception';
import { CustomerNotFoundException } from './errors/customer-not-found.exception';
import { AdminOnboardingSummaryResponseDto } from './dto/admin-onboarding-summary.response.dto';
import { CreateOnboardingDto } from './dto/create-onboarding.dto';
import { CreateOnboardingResponseDto } from './dto/create-onboarding.response.dto';
import { ManualReviewResponseDto } from './dto/manual-review.response.dto';
import { SubmitOnboardingResponseDto } from './dto/submit-onboarding.response.dto';
import { ListAdminOnboardingsQueryDto } from './dto/list-admin-onboardings.query.dto';
import { ListAdminOnboardingsResponseDto } from './dto/list-admin-onboardings.response.dto';
import {
  AcceptAgreementResponseDto,
  LinkAgreementResponseDto,
  OnboardingAgreementsResponseDto,
  toOnboardingAgreementsResponse,
} from './dto/onboarding-agreements.response.dto';
import { generateUuidV7 } from '../utils/uuid.util';
import { CUSTOMER_MODE, type WorkflowManualTransitionStatus } from '@tsh/ddl-schema';
import {
  ConnectorExecutionResult,
  type ConnectorExecutionStatus,
  type ConnectorPendingExecution,
} from '../connectors/ports/connector-execution-result';
import { ManualTransitionNotAvailableException } from './errors/manual-transition-not-available.exception';
import { OnboardingAwaitingConnectorException } from './errors/onboarding-awaiting-connector.exception';
import { OnboardingCompletedException } from './errors/onboarding-completed.exception';
import { ConnectorCallbackSupersededError } from '../connectors/errors/connector-callback-superseded.error';
import { OnboardingNotFoundException } from './errors/onboarding-not-found.exception';
import { InvalidStepDataException } from './errors/invalid-step-data.exception';
import type { OnboardingEntity } from './entity/onboarding.entity';
import { UnknownWorkflowEvaluationException } from './errors/unknown-workflow-evaluation.exception';
import { AuditService, RejectedAttemptOutcome } from '../audit/audit.service';
import type { AuditOnboardingSnapshot } from '../audit/audit.types';
import { markAuditRecorded } from '../audit/audit-recorded.marker';
import { toPaginatedMeta } from '../pagination';
import { OrganizationSettingsService } from '../organization-settings/organization-settings.service';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { OnboardingAgreementsRepository } from './onboarding-agreements.repository';
import { LocalRecordDropService } from './local-record-drop.service';
import { OnboardingsRepository } from './onboardings.repository';
import type { Workflow } from '../workflows/domain/workflow';
import { WorkflowEntity } from '../workflows/entity/workflow.entity';
import { WorkflowVersionEntity } from '../workflows/entity/workflow-version.entity';
import { WorkflowRegistryService } from '../workflows/workflow-registry.service';
import type { ConnectorRejectionReason } from '../connectors/ports/connector-execution.port';
import { WebhookService } from '../webhook/webhook.service';

export type ConnectorExecutionAuditProjection = {
  status: ConnectorExecutionStatus;
  errors?: Readonly<Record<string, readonly string[]>>;
  reason?: ConnectorRejectionReason;
  metadata?: Readonly<Record<string, unknown>>;
  pending?: ConnectorPendingExecution;
};

/**
 * What distinguishes a connector's continuation of a parked step from a client submit. `origin`
 * decides which audit row the applied result writes; `pendingConnector` is the park the result
 * was computed for, re-checked under the row lock.
 */
export type SubmitContinuation = Readonly<{
  providerIdentity?: string;
  origin?: 'provider_callback' | 'admin_reconcile';
  operatorId?: string;
  resolvedConnector?: Readonly<{
    connectorOrder: number;
    result: ConnectorExecutionResult;
    pendingConnector?: ConnectorPendingExecution;
  }>;
}>;

@Injectable()
export class OnboardingsService {
  private readonly logger = new Logger(OnboardingsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly onboardingsRepository: OnboardingsRepository,
    private readonly workflowRegistryService: WorkflowRegistryService,
    private readonly webhookService: WebhookService,
    private readonly auditService: AuditService,
    private readonly agreementsService: AgreementsService,
    private readonly onboardingAgreementsRepository: OnboardingAgreementsRepository,
    private readonly organizationsRepository: OrganizationsRepository,
    private readonly customersRepository: CustomersRepository,
    private readonly customerDataDeliveriesRepository: CustomerDataDeliveriesRepository,
    private readonly organizationSettingsService: OrganizationSettingsService,
    private readonly localRecordDropService: LocalRecordDropService,
  ) {}

  async start(dto: CreateOnboardingDto): Promise<CreateOnboardingResponseDto> {
    const { workflow, versionId } = await this.workflowRegistryService.resolveForStart(
      dto.workflowId,
    );
    const initialState = workflow.initialize();

    const declaration = workflow.findCustomerDeclaration();
    // A null key is an absent one.
    const existingCustomerId = dto.customerId ?? null;
    const externalId = dto.customerExternalId ?? null;

    if (existingCustomerId !== null) {
      // Refused before any lookup, so the key cannot be used to probe customers.
      if (
        declaration?.mode !== CUSTOMER_MODE.either &&
        declaration?.mode !== CUSTOMER_MODE.requiresExisting
      ) {
        throw new CustomerIdNotAcceptedException();
      }

      // The linked customer's own external id is the one the onboarding carries.
      if (externalId !== null) {
        throw new CustomerExternalIdNotAcceptedException();
      }
    } else if (declaration?.mode === CUSTOMER_MODE.requiresExisting) {
      throw new CustomerIdRequiredException();
    } else if (externalId !== null && declaration === undefined) {
      throw new CustomerExternalIdNotAcceptedException();
    }

    const onboardingId = generateUuidV7();

    const onboarding = await this.dataSource.transaction(async (manager) => {
      // Resolved before the row exists: a family the workflow declares but nobody published is a
      // configuration gap, and an onboarding created against it would owe an agreement that does
      // not exist.
      const agreements = await this.resolveDeclaredAgreements(
        manager,
        workflow.getDeclaredAgreementKeys(),
      );

      const organizationId = await this.organizationsRepository.getDefaultId(manager);

      let customerId: string | null = null;
      let customerExternalId = externalId;

      if (existingCustomerId !== null) {
        // Linking claims no external id, so no advisory lock; the customer's own is copied under a
        // shared row lock, which a change of that id waits for, so the copy cannot go stale.
        const customer = await this.customersRepository.findById(
          manager,
          organizationId,
          existingCustomerId,
          'pessimistic_read',
        );

        if (customer === null) {
          throw new CustomerNotFoundException();
        }

        customerId = customer.id;
        customerExternalId = customer.externalId;
      } else if (externalId !== null) {
        // Before the checks, so a concurrent start with the same id waits for this one to commit
        // and then sees the onboarding that holds it.
        await this.customersRepository.lockExternalId(manager, organizationId, externalId);

        if (
          await this.customersRepository.isExternalIdClaimed(manager, organizationId, externalId)
        ) {
          throw new CustomerExternalIdTakenException();
        }
      }

      const createdOnboarding = await this.onboardingsRepository.createInitial(manager, {
        id: onboardingId,
        organizationId,
        workflowVersionId: versionId,
        status: initialState.status,
        currentStep: initialState.currentStep,
        context: {},
        expiresAt: null,
        completedAt: null,
        rejectionReason: null,
        scores: initialState.scores,
        pendingConnector: null,
        customerId,
        customerExternalId,
      });

      // `createInitial` returns a freshly saved row, not a joined read, so the relation
      // `getWorkflowKey()`/`getWorkflowVersionNumber()` read through — what `webhookService.notify`
      // needs below — is populated from the resolved workflow already in hand rather than a
      // further query.
      createdOnboarding.workflowVersion = Object.assign(new WorkflowVersionEntity(), {
        workflowVersionId: versionId,
        version: workflow.version,
        workflow: Object.assign(new WorkflowEntity(), { key: workflow.id, name: workflow.name }),
      });

      await this.auditService.log(manager, {
        action: 'onboarding.started',
        onboarding: {
          id: createdOnboarding.id,
          workflowId: workflow.id,
          workflowVersion: workflow.version,
          status: createdOnboarding.status,
          currentStep: createdOnboarding.currentStep,
          scores: createdOnboarding.scores,
        },
        appliedStep: null,
      });

      // Deliberately silent: the step collecting these agreements renders them itself, and the
      // creation already notifies through `onboarding.state_changed`.
      for (const agreement of agreements) {
        await this.agreementsService.linkPending(
          manager,
          agreement,
          createdOnboarding.id,
          'onboarding_start',
        );
      }

      return createdOnboarding;
    });

    await this.webhookService.notify(onboarding, workflow);

    return {
      onboardingId,
      status: onboarding.status,
      currentStep: onboarding.currentStep,
      expiresAt: null,
    };
  }

  async listForAdmin(
    query: ListAdminOnboardingsQueryDto,
  ): Promise<ListAdminOnboardingsResponseDto> {
    const result = await this.onboardingsRepository.findForAdmin(this.dataSource.manager, query);

    return {
      items: result.items.map((onboarding) => this.toAdminSummary(onboarding)),
      meta: toPaginatedMeta(result),
    };
  }

  /**
   * One onboarding by id, in the same shape the list reports it. A reader opening a single record
   * asks for it by primary key rather than filtering the list down to one row, so an id that
   * matches nothing is a plain not-found instead of an empty page.
   */
  async getForAdmin(onboardingId: string): Promise<AdminOnboardingSummaryResponseDto> {
    return this.toAdminSummary(await this.getOnboarding(onboardingId));
  }

  /**
   * Every agreement family this onboarding holds, as accepted-versus-latest.
   *
   * Read outside a transaction: it is a report, and the link rows it reads are each written
   * atomically by whoever wrote them.
   */
  async listAgreements(onboardingId: string): Promise<OnboardingAgreementsResponseDto> {
    const onboarding = await this.getOnboarding(onboardingId);
    const summaries = await this.onboardingAgreementsRepository.findSummaries(
      this.dataSource.manager,
      onboarding.id,
    );

    return toOnboardingAgreementsResponse(onboarding.id, summaries);
  }

  /**
   * Links one published version to one onboarding as `pending`, out of band of any flow the user
   * is walking — which is exactly the case the agreement notification exists for.
   *
   * Idempotent, and at most one notification per link: `linkPending` reports whether the pair was
   * already linked, and a repeat enqueues nothing. The notification goes out only once the
   * transaction has committed, for the same reason the publish fan-out waits — an outbox row for
   * a rolled-back link would announce an agreement nobody owes.
   */
  async linkAgreement(
    onboardingId: string,
    agreementId: string,
  ): Promise<LinkAgreementResponseDto> {
    const onboarding = await this.getOnboarding(onboardingId);

    const link = await this.dataSource.transaction(async (manager) => {
      const agreement = await this.agreementsService.getById(manager, agreementId);
      const created = await this.agreementsService.linkPending(
        manager,
        agreement,
        onboarding.id,
        'manual',
      );

      return {
        agreement,
        created,
        previousAcceptedVersion: created
          ? await this.findAcceptedVersion(manager, onboarding.id, agreement.agreement.key)
          : null,
      };
    });

    if (link.created) {
      // The link and its audit row are already committed. A workflow revision that no longer
      // loads costs this link its notification and nothing else - failing the request here would
      // hand the caller a 404 over work that succeeded, and the retry it invites reports
      // `created: false` and enqueues nothing, losing the notification for good.
      const workflow = await this.findWorkflow(onboarding);

      if (workflow !== undefined) {
        await this.webhookService.notifyAgreementPending(
          onboarding,
          workflow,
          link.agreement,
          link.previousAcceptedVersion,
        );
      }
    }

    return {
      onboardingId: onboarding.id,
      agreementId: link.agreement.agreementVersionId,
      key: link.agreement.agreement.key,
      version: link.agreement.version,
      created: link.created,
    };
  }

  /**
   * Records that the end user accepted one published version.
   *
   * Deliberately not gated on the lifecycle status: an approved customer still has to be able to
   * accept a new version of the terms, and refusing here would leave them permanently outdated
   * with no way back. Accepting a version that has since been superseded is allowed too — it
   * simply leaves the family `outdated`.
   *
   * It is gated on the link already existing, and that is what keeps this route from being a
   * second, unguarded way to create one: the pair must already be linked by a start, a submit, a
   * publish or an operator's `POST /agreements`, all of which decide which families an onboarding
   * owes. Without it, anyone holding an onboarding id could attach any published version to it and
   * make the next publish of that family notify the client's endpoint.
   */
  async acceptAgreement(
    onboardingId: string,
    agreementId: string,
  ): Promise<AcceptAgreementResponseDto> {
    const onboarding = await this.getOnboarding(onboardingId);

    return this.dataSource.transaction(async (manager) => {
      const agreement = await this.agreementsService.getById(manager, agreementId);
      const existing = await this.onboardingAgreementsRepository.findLink(
        manager,
        agreement,
        onboarding.id,
      );

      if (existing === undefined) {
        throw new AgreementNotFoundException();
      }

      const link = await this.onboardingAgreementsRepository.acceptLink(
        manager,
        agreement,
        onboarding.id,
        new Date(),
      );

      await this.auditService.logAgreement(manager, {
        action: 'agreement.accepted',
        resourceId: onboarding.id,
        metadata: {
          agreementId: agreement.agreementVersionId,
          key: agreement.agreement.key,
          version: agreement.version,
          origin: 'manual',
        },
      });

      return {
        onboardingId: onboarding.id,
        agreementId: agreement.agreementVersionId,
        key: agreement.agreement.key,
        version: agreement.version,
        acceptedAt: link.acceptedAt === null ? null : link.acceptedAt.toISOString(),
      };
    });
  }

  private async getOnboarding(onboardingId: string): Promise<OnboardingEntity> {
    const onboarding = await this.onboardingsRepository.findById(
      this.dataSource.manager,
      onboardingId,
    );

    if (!onboarding) {
      throw new OnboardingNotFoundException();
    }

    return onboarding;
  }

  /**
   * The workflow revision an onboarding was started against, or `undefined` when it can no longer
   * be loaded. Only for notifying after a committed write: the event is addressed to that
   * revision's own notify webhook, and a revision that has gone costs the event, not the write.
   */
  private async findWorkflow(onboarding: OnboardingEntity): Promise<Workflow | undefined> {
    return this.workflowRegistryService.getByVersionId(onboarding.workflowVersionId).catch(() => {
      this.logger.warn(
        `AGREEMENT_NOTIFICATION_SUPPRESSED onboardingId=${onboarding.id} reason=workflow_unavailable workflowId=${onboarding.getWorkflowKey()} workflowVersion=${onboarding.getWorkflowVersionNumber()}`,
      );

      return undefined;
    });
  }

  /**
   * The highest version of a family this onboarding has accepted, which the agreement
   * notification reports as what it is now behind on. Absent from the summaries — or held but
   * never accepted — is a null, not a zero.
   */
  private async findAcceptedVersion(
    manager: EntityManager,
    onboardingId: string,
    key: string,
  ): Promise<number | null> {
    const summaries = await this.onboardingAgreementsRepository.findSummaries(
      manager,
      onboardingId,
    );

    return summaries.find((summary) => summary.key === key)?.acceptedVersion ?? null;
  }

  private toAdminSummary(onboarding: OnboardingEntity): AdminOnboardingSummaryResponseDto {
    return {
      onboardingId: onboarding.id,
      workflowId: onboarding.getWorkflowKey(),
      workflowVersion: onboarding.getWorkflowVersionNumber(),
      status: onboarding.status,
      currentStep: onboarding.currentStep,
      expiresAt: onboarding.expiresAt,
      createdAt: onboarding.createdAt,
      updatedAt: onboarding.updatedAt,
      completedAt: onboarding.completedAt,
      rejectionReason: onboarding.rejectionReason,
      scores: onboarding.scores,
      customerId: onboarding.customerId,
      agreementStatus: onboarding.getAgreementStatus(),
      pendingConnector: onboarding.pendingConnector
        ? {
            connectorId: onboarding.pendingConnector.connectorId,
            connectorName: onboarding.pendingConnector.connectorName,
            connectorOrder: onboarding.pendingConnector.connectorOrder,
            parkedAt: onboarding.pendingConnector.parkedAt ?? null,
          }
        : null,
    };
  }

  /**
   * The audit trail's onboarding shape, read through the workflow name/version accessors rather
   * than a raw field: `AuditOnboardingSnapshot` fixes `workflowId`/`workflowVersion` as a name and
   * an integer, and those now live two relations away from the row.
   */
  private toAuditSnapshot(onboarding: OnboardingEntity): AuditOnboardingSnapshot {
    return {
      id: onboarding.id,
      workflowId: onboarding.getWorkflowKey(),
      workflowVersion: onboarding.getWorkflowVersionNumber(),
      status: onboarding.status,
      currentStep: onboarding.currentStep,
      scores: onboarding.scores,
    };
  }

  async manualReview(
    onboardingId: string,
    trigger: WorkflowManualTransitionStatus,
  ): Promise<ManualReviewResponseDto> {
    const onboarding = await this.onboardingsRepository.findById(
      this.dataSource.manager,
      onboardingId,
    );

    if (!onboarding) {
      await this.auditService.logRejectedAttempt(this.dataSource, {
        operation: 'manual_review',
        outcome: 'onboarding_not_found',
        resourceId: onboardingId,
      });
      throw markAuditRecorded(new OnboardingNotFoundException());
    }

    const workflow = await this.workflowRegistryService.getByVersionId(
      onboarding.workflowVersionId,
    );

    let recordDropped = false;

    try {
      const response = await this.dataSource.transaction(async (manager) => {
        await this.onboardingsRepository.lockAndRefreshPreflight(manager, onboarding);
        onboarding.capturePreMutationWebhookSnapshot();

        if (onboarding.isApproved() || onboarding.isCompleted()) {
          throw new OnboardingCompletedException();
        }

        const result = workflow.evaluateManual(
          {
            currentStep: onboarding.currentStep,
            submittedData: {},
            onboardingContext: onboarding.context,
            onboardingScores: onboarding.scores,
          },
          trigger,
        );

        if (result.isManualTransitionUnavailable()) {
          throw new ManualTransitionNotAvailableException();
        }

        if (result.isUnknownEvaluation()) {
          throw new UnknownWorkflowEvaluationException();
        }

        const nextState = result.getNextState()!;
        const appliedStep = result.getAppliedStep();
        const previousOnboarding = this.toAuditSnapshot(onboarding);

        onboarding.setLifecycleTakenTransition(result.getTakenTransition());

        Object.assign(onboarding, nextState);

        // Only an approval accepts the step; a rejection or an invalid verdict creates nothing.
        if (trigger === 'manual.approve') {
          await this.createDeclaredCustomer(manager, workflow, appliedStep ?? null, onboarding);
        }

        await this.onboardingsRepository.saveLocked(manager, onboarding);
        await this.auditService.log(manager, {
          action: 'onboarding.manual_review_decision',
          previousOnboarding,
          newOnboarding: this.toAuditSnapshot(onboarding),
          appliedStep,
          manualTrigger: trigger,
        });

        // The last write: it clears the context the writes above may still read.
        recordDropped = await this.dropLocalRecordIfDue(manager, onboarding);

        return {
          appliedStep,
          status: onboarding.status,
          currentStep: onboarding.currentStep,
        };
      });

      // Erased before notify: eraseDocuments never throws, notify may.

      if (recordDropped) {
        await this.localRecordDropService.eraseDocuments(onboarding.id);
      }

      await this.webhookService.notify(onboarding, workflow);

      return response;
    } catch (error: unknown) {
      const rejectedAttemptOutcome = this.mapManualReviewRejectedAttemptOutcome(error);

      if (rejectedAttemptOutcome !== null) {
        await this.auditService.logRejectedAttempt(this.dataSource, {
          operation: 'manual_review',
          outcome: rejectedAttemptOutcome,
          resourceId: onboardingId,
        });
        markAuditRecorded(error);
      }

      await this.webhookService.notifyError(error, onboarding, workflow);

      throw error;
    }
  }

  async submit(
    onboardingId: string,
    submittedData: unknown,
    continuation?: SubmitContinuation,
  ): Promise<SubmitOnboardingResponseDto> {
    const onboarding = await this.onboardingsRepository.findById(
      this.dataSource.manager,
      onboardingId,
    );

    if (!onboarding) {
      await this.auditService.logRejectedAttempt(this.dataSource, {
        operation: 'submit',
        outcome: 'onboarding_not_found',
        resourceId: onboardingId,
      });
      throw markAuditRecorded(new OnboardingNotFoundException());
    }

    const workflow = await this.workflowRegistryService.getByVersionId(
      onboarding.workflowVersionId,
    );

    let recordDropped = false;

    try {
      const response = await this.dataSource.transaction(async (manager) => {
        await this.onboardingsRepository.lockAndRefreshPreflight(manager, onboarding);
        onboarding.capturePreMutationWebhookSnapshot();

        // The adapter read the park without a lock; only the locked row says whether the
        // onboarding still waits on that attempt. Checked before the completed guard: a late
        // callback for an onboarding a reconcile or another callback has since decided is a
        // redelivery to acknowledge, not a 409 the provider would keep retrying.
        const expectedPark = continuation?.resolvedConnector?.pendingConnector;

        if (expectedPark !== undefined && !onboarding.isParkedOn(expectedPark)) {
          throw new ConnectorCallbackSupersededError(onboarding.id, expectedPark.connectorId);
        }

        if (onboarding.isApproved() || onboarding.isCompleted()) {
          throw new OnboardingCompletedException();
        }

        // A parked step is the provider's to decide: a client resubmit would open a second
        // attempt there and pay for it, and the earlier attempt's decision would then be dropped.
        if (onboarding.pendingConnector !== null && continuation?.resolvedConnector === undefined) {
          throw new OnboardingAwaitingConnectorException(onboarding.pendingConnector);
        }

        const evaluationResult = await workflow.evaluate({
          currentStep: onboarding.currentStep,
          submittedData,
          onboardingContext: onboarding.context,
          onboardingId: onboarding.id,
          onboardingScores: onboarding.scores,
          customerId: onboarding.customerId,
          customerExternalId: onboarding.customerExternalId,
          continuation:
            continuation?.resolvedConnector !== undefined
              ? { resolvedConnector: continuation.resolvedConnector }
              : undefined,
        });

        if (evaluationResult.isRetryableInvalidData()) {
          throw new InvalidStepDataException(evaluationResult.getErrors());
        }

        if (evaluationResult.isUnknownEvaluation()) {
          throw new UnknownWorkflowEvaluationException();
        }

        const previousOnboarding = this.toAuditSnapshot(onboarding);

        const nextState = this.stampParkedAt(evaluationResult.getNextState()!);
        const appliedStep = evaluationResult.getAppliedStep();

        onboarding.setLifecycleTakenTransition(evaluationResult.getTakenTransition());

        Object.assign(onboarding, nextState);

        // Only an accepted step takes one of its declared transitions: a park, a connector
        // rejection or a failure-made invalid outcome leaves the step unfinished.
        if (evaluationResult.isAccepted()) {
          await this.createDeclaredCustomer(manager, workflow, appliedStep ?? null, onboarding);
        }

        await this.recordCustomerDataDeliveries(
          manager,
          workflow,
          evaluationResult.getCustomerDataDeliveries(),
          appliedStep ?? null,
          onboarding,
        );

        await this.onboardingsRepository.saveLocked(manager, onboarding);
        await this.auditService.log(manager, {
          action: 'onboarding.state_transition',
          previousOnboarding,
          newOnboarding: this.toAuditSnapshot(onboarding),
          appliedStep: appliedStep ?? null,
        });

        await this.acceptDeclaredAgreements(manager, workflow, appliedStep ?? null, onboarding);

        if (
          continuation?.providerIdentity !== undefined &&
          continuation.resolvedConnector !== undefined
        ) {
          await this.logAppliedContinuation(manager, onboarding, submittedData, {
            ...continuation,
            providerIdentity: continuation.providerIdentity,
            resolvedConnector: continuation.resolvedConnector,
          });
        }

        // The last write: it clears the context the writes above may still read.
        recordDropped = await this.dropLocalRecordIfDue(manager, onboarding);

        return {
          appliedStep: appliedStep ?? null,
          status: onboarding.status,
          currentStep: onboarding.currentStep,
          rejectionReason: onboarding.rejectionReason,
        } satisfies SubmitOnboardingResponseDto;
      });

      // Erased before notify: eraseDocuments never throws, notify may.

      if (recordDropped) {
        await this.localRecordDropService.eraseDocuments(onboarding.id);
      }

      await this.webhookService.notify(onboarding, workflow);

      return response;
    } catch (error: unknown) {
      // Nothing changed and nobody asked: the webhook controller acknowledges it, and a client
      // notification would announce an error the onboarding never had.
      if (error instanceof ConnectorCallbackSupersededError) {
        throw error;
      }

      // The provider delivered, and what it delivered is that the step's data is wrong: the park
      // is spent and the step is the client's to resubmit. The transaction above rolled back with
      // the refusal, so the release is its own.
      if (
        error instanceof InvalidStepDataException &&
        continuation?.resolvedConnector !== undefined
      ) {
        await this.releasePark(onboarding, continuation.resolvedConnector);
      }

      const rejectedAttemptOutcome = this.mapSubmitRejectedAttemptOutcome(error);

      if (rejectedAttemptOutcome !== null) {
        await this.auditService.logRejectedAttempt(this.dataSource, {
          operation: 'submit',
          outcome: rejectedAttemptOutcome,
          resourceId: onboardingId,
        });
        markAuditRecorded(error);
      }

      await this.webhookService.notifyError(error, onboarding, workflow);

      throw error;
    }
  }

  /**
   * The row that says who applied a connector's result: the engine on a provider's callback, or
   * the operator who asked the provider instead of waiting. Both carry the same metadata so a
   * reader can tell the two apart by action alone.
   */
  /** Drops the local record when the finishing step is due to, and persists the cleared row. */
  private async dropLocalRecordIfDue(
    manager: EntityManager,
    onboarding: OnboardingEntity,
  ): Promise<boolean> {
    const dropped = await this.localRecordDropService.dropIfDue(manager, onboarding);

    if (dropped) {
      await this.onboardingsRepository.saveLocked(manager, onboarding);
    }

    return dropped;
  }

  private async logAppliedContinuation(
    manager: EntityManager,
    onboarding: OnboardingEntity,
    submittedData: unknown,
    continuation: Required<Pick<SubmitContinuation, 'providerIdentity' | 'resolvedConnector'>> &
      SubmitContinuation,
  ): Promise<void> {
    const connectorExecutionResult = this.mapConnectorExecutionResult(
      continuation.resolvedConnector.result,
    );

    if (continuation.origin === 'admin_reconcile') {
      await this.auditService.logPendingConnectorReconcile(manager, {
        action: 'onboarding.pending_connector_reconciled',
        actorId: continuation.operatorId ?? '',
        resourceId: onboarding.id,
        metadata: {
          connectorId: continuation.providerIdentity,
          connectorOrder: continuation.resolvedConnector.connectorOrder,
          providerIdentity: continuation.providerIdentity,
          submittedData,
          connectorExecutionResult,
        },
      });

      return;
    }

    await this.auditService.logWebhook(manager, {
      action: 'webhook.inbound_callback_applied',
      resourceType: 'onboarding',
      resourceId: onboarding.id,
      metadata: {
        providerIdentity: continuation.providerIdentity,
        connectorOrder: continuation.resolvedConnector.connectorOrder,
        submittedData,
        connectorExecutionResult,
        outcome: 'persisted',
      },
    });
  }

  /**
   * Clears the park a continuation was decided for, if the locked row still holds it. A
   * continuation that names its park must match it exactly; one that only knows its slot — the
   * fixture adapters correlate through their own stores — matches the park on that connector
   * order. A row that has moved on — a newer attempt, a switch — is left as it is.
   */
  private async releasePark(
    onboarding: OnboardingEntity,
    spent: NonNullable<SubmitContinuation['resolvedConnector']>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.onboardingsRepository.lockAndRefreshPreflight(manager, onboarding);

      const stillHeld =
        spent.pendingConnector !== undefined
          ? onboarding.isParkedOn(spent.pendingConnector)
          : onboarding.pendingConnector?.connectorOrder === spent.connectorOrder;

      if (!stillHeld) {
        return;
      }

      onboarding.pendingConnector = null;
      await this.onboardingsRepository.saveLocked(manager, onboarding);
    });
  }

  /**
   * Stamps a fresh park with the time it was written, here rather than in the domain so
   * `Workflow` stays clock-free. A re-park carries the stored record, stamp included.
   */
  private stampParkedAt<T extends { pendingConnector: ConnectorPendingExecution | null }>(
    nextState: T,
  ): T {
    const pending = nextState.pendingConnector;

    if (pending === null || pending.parkedAt !== undefined) {
      return nextState;
    }

    return { ...nextState, pendingConnector: { ...pending, parkedAt: new Date().toISOString() } };
  }

  /**
   * The highest published version of each family named, in the order asked for. A key nobody has
   * published stops the caller here rather than letting an onboarding proceed owing an agreement
   * that does not exist.
   */
  private async resolveDeclaredAgreements(
    manager: EntityManager,
    keys: readonly string[],
  ): Promise<AgreementVersionEntity[]> {
    if (keys.length === 0) {
      return [];
    }

    const latestByKey = await this.agreementsService.findLatestForKeys(manager, keys);

    return keys.map((key) => {
      const agreement = latestByKey.get(key);

      if (agreement === undefined) {
        throw new AgreementNotPublishedException(key);
      }

      return agreement;
    });
  }

  /**
   * Records each acknowledged delivery of the customer's data, in the transaction that applied
   * the step, so a delivery is never on record for a move that rolled back. What the local record
   * keeps is frozen here: the step's own choice, else the organization's, read in this transaction.
   */
  private async recordCustomerDataDeliveries(
    manager: EntityManager,
    workflow: Workflow,
    deliveries: readonly CustomerDataDelivery[],
    appliedStep: string | null,
    onboarding: OnboardingEntity,
  ): Promise<void> {
    if (deliveries.length === 0) {
      return;
    }

    // The step type requires the customer declaration to come first, so the customer exists.
    if (onboarding.customerId === null || appliedStep === null) {
      throw new Error(
        `Onboarding ${onboarding.id} delivered customer data without a customer or an applied step`,
      );
    }

    const localRecord =
      workflow.findStepLocalRecord(appliedStep) ??
      (await this.organizationSettingsService.getLocalRecord(manager, onboarding.organizationId));

    for (const delivery of deliveries) {
      await this.customerDataDeliveriesRepository.create(manager, {
        onboardingId: onboarding.id,
        customerId: onboarding.customerId,
        organizationId: onboarding.organizationId,
        stepName: appliedStep,
        connectorId: delivery.connectorId,
        connectorName: delivery.connectorName,
        deliveredAt: delivery.deliveredAt,
        localRecord,
      });
      await this.auditService.logCustomerDataDelivered(manager, {
        resourceId: onboarding.id,
        metadata: {
          stepName: appliedStep,
          connectorId: delivery.connectorId,
          connectorName: delivery.connectorName,
          localRecord,
        },
      });
    }
  }

  /**
   * Creates the customer the workflow's declaration stands for, in the onboarding's own
   * organization, once: an onboarding that already holds one (a loop back to the step) keeps it.
   * Called when the declared step is accepted: by a submit, or by a manual review that approves it.
   */
  private async createDeclaredCustomer(
    manager: EntityManager,
    workflow: Workflow,
    appliedStep: string | null,
    onboarding: OnboardingEntity,
  ): Promise<void> {
    const declaration = workflow.findCustomerDeclaration();

    if (
      declaration === undefined ||
      declaration.mode === CUSTOMER_MODE.requiresExisting ||
      appliedStep !== declaration.step ||
      onboarding.customerId !== null
    ) {
      return;
    }

    try {
      if (onboarding.customerExternalId !== null) {
        await this.customersRepository.lockExternalId(
          manager,
          onboarding.organizationId,
          onboarding.customerExternalId,
        );
      }

      const customer = await this.customersRepository.create(manager, {
        organizationId: onboarding.organizationId,
        externalId: onboarding.customerExternalId,
      });

      onboarding.customerId = customer.id;
    } catch (error: unknown) {
      if (error instanceof CustomerExternalIdTakenError) {
        throw new CustomerExternalIdTakenException();
      }

      throw error;
    }
  }

  /**
   * Records the acceptances the step just applied carries, in the transaction that wrote the
   * state they came from.
   *
   * Each declaration names a boolean field of the step it binds to, which the workflow validator
   * already proved is declared and persisted, so the marker is simply read back from the
   * post-transition context. A step no declaration binds to — or one whose families the user did
   * not tick — returns without asking the database anything.
   */
  private async acceptDeclaredAgreements(
    manager: EntityManager,
    workflow: Workflow,
    appliedStep: string | null,
    onboarding: OnboardingEntity,
  ): Promise<void> {
    const declarations = workflow.findStepAgreements(appliedStep);
    const acceptedKeys = declarations
      .filter((declaration) => onboarding.context[declaration.acceptedWhen] === true)
      .map((declaration) => declaration.key);

    if (acceptedKeys.length === 0) {
      return;
    }

    const agreements = await this.resolveDeclaredAgreements(manager, acceptedKeys);
    const acceptedAt = new Date();

    for (const agreement of agreements) {
      await this.onboardingAgreementsRepository.acceptLink(
        manager,
        agreement,
        onboarding.id,
        acceptedAt,
      );
      await this.auditService.logAgreement(manager, {
        action: 'agreement.accepted',
        resourceId: onboarding.id,
        metadata: {
          agreementId: agreement.agreementVersionId,
          key: agreement.agreement.key,
          version: agreement.version,
          origin: 'step_submit',
        },
      });
    }
  }

  private mapSubmitRejectedAttemptOutcome(error: unknown): RejectedAttemptOutcome | null {
    if (error instanceof OnboardingCompletedException) {
      return 'onboarding_completed';
    }

    if (error instanceof OnboardingAwaitingConnectorException) {
      return 'awaiting_connector';
    }

    if (error instanceof InvalidStepDataException) {
      return 'retryable_invalid_data';
    }

    if (error instanceof UnknownWorkflowEvaluationException) {
      return 'unknown_workflow_evaluation';
    }

    // `null` means no `onboarding.rejected_attempt` row was written for this error - e.g. the
    // ONBOARDING_LOCK_REFRESH_FAILED path or a connector-propagated failure. Leave the error
    // unmarked so the global exception filter records it; do not mark these paths.
    return null;
  }

  private mapConnectorExecutionResult(
    result: ConnectorExecutionResult,
  ): ConnectorExecutionAuditProjection {
    const projection: ConnectorExecutionAuditProjection = {
      status: result.status,
    };

    if (result.errors !== undefined) {
      projection.errors = result.errors;
    }

    if (result.reason !== undefined) {
      projection.reason = result.reason;
    }

    if (result.metadata !== undefined) {
      projection.metadata = result.metadata;
    }

    if (result.pending !== undefined) {
      projection.pending = result.pending;
    }

    return projection;
  }

  private mapManualReviewRejectedAttemptOutcome(error: unknown): RejectedAttemptOutcome | null {
    if (error instanceof OnboardingCompletedException) {
      return 'onboarding_completed';
    }

    if (error instanceof ManualTransitionNotAvailableException) {
      return 'transition_unavailable';
    }

    if (error instanceof UnknownWorkflowEvaluationException) {
      return 'unknown_workflow_evaluation';
    }

    // `null` means no `onboarding.rejected_attempt` row was written for this error - e.g. the
    // ONBOARDING_LOCK_REFRESH_FAILED path or a connector-propagated failure. Leave the error
    // unmarked so the global exception filter records it; do not mark these paths.
    return null;
  }
}
