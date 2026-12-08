import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  NormalizedWorkflowConnectorDeclaration,
  NormalizedWorkflowConnectorFallback,
} from '@tsh/ddl-schema';
import type { ConnectorPendingExecution } from '../ports/connector-execution-result';
import { OnboardingEntity } from '../../onboardings/entity/onboarding.entity';
import { WorkflowRegistryService } from '../../workflows/workflow-registry.service';
import { KYC_OUTCOME_FIELD } from '../adapters/built-in/kyc/kyc-contract';

/**
 * The `kycOutcome` a retry verdict leaves in an onboarding's context. `@tsh/ddl-schema` owns the
 * outcome vocabulary as an array only, so the one value this resolver queries by is named here.
 */
const KYC_RETRY_OUTCOME = 'retry';

export type AwaitingCallbackConnectorReferenceInput = {
  readonly connectorId: string;
  readonly providerReference: string;
};

export type OpenVerificationInput = {
  readonly customerId: string;
  readonly connectorId: string;
  readonly excludeOnboardingId: string;
};

/** An onboarding still in progress: neither approved nor completed (as `findConnector` reads it). */
const UNFINISHED_ONBOARDING_SQL =
  "onboarding.status <> 'approved' AND onboarding.completed_at IS NULL";

/**
 * Everything a callback handler needs about the connector its onboarding is currently parked on:
 * the order for `ConnectorExecutionResult.pending()`, the onboarding entity the lookup already
 * loaded, and the matching connector declaration (so a caller needing its `config` — Sumsub's
 * `maxAttemptsPerDocSet`, for instance — does not have to repeat this same resolution).
 */
export type AwaitingCallbackConnectorResolution = Readonly<{
  connectorOrder: number;
  onboarding: OnboardingEntity;
  connector: NormalizedWorkflowConnectorFallback;
  pendingConnector: ConnectorPendingExecution;
}>;

export type AwaitingCallbackConnectorResolutionInput = {
  readonly onboardingId: string;
  readonly connectorId: string;
};

/**
 * Resolves the parked connector's declaration and `connectorOrder` for a callback from the park
 * persisted on the onboarding (`pendingConnector`): an operator may switch the step's connector
 * while an onboarding waits, and the callback must still reach the provider the park happened
 * on. Only the park answers — an onboarding on the step but not parked (a retry verdict cleared
 * the park and the client has not resubmitted) resolves to `undefined`, so a late decision for
 * an attempt it no longer waits on cannot decide it. `undefined` also doubles as the redelivery
 * guard: once the first delivery has advanced the step, a redelivery no longer finds the
 * connector on the current step and resolves to `undefined` instead of erroring.
 */
@Injectable()
export class AwaitingCallbackConnectorResolver {
  private readonly logger = new Logger(AwaitingCallbackConnectorResolver.name);

  constructor(
    @InjectRepository(OnboardingEntity)
    private readonly onboardingsRepository: Repository<OnboardingEntity>,
    /**
     * `forwardRef` at the parameter level: this resolver is a dependency of `SumsubKycConnector`,
     * one of `CONNECTOR_ADAPTER_COLLECTION`'s members, and `WorkflowRegistryService` optionally
     * injects `WORKFLOW_CONNECTOR_EXECUTION_PORT`, which resolves back to that same collection —
     * a genuine provider-level cycle. Without deferring this token, Nest's DI hangs on it rather
     * than erroring.
     */
    @Inject(forwardRef(() => WorkflowRegistryService))
    private readonly workflowRegistryService: WorkflowRegistryService,
  ) {}

  async findConnector(
    input: AwaitingCallbackConnectorResolutionInput,
  ): Promise<AwaitingCallbackConnectorResolution | undefined> {
    const onboarding = await this.onboardingsRepository.findOne({
      where: { id: input.onboardingId },
    });

    if (!onboarding || onboarding.isApproved() || onboarding.isCompleted()) {
      return undefined;
    }

    if (onboarding.currentStep === null) {
      return undefined;
    }

    const workflow = await this.workflowRegistryService.getByVersionId(
      onboarding.workflowVersionId,
    );
    const step = workflow.findStep(onboarding.currentStep);

    if (!step) {
      return undefined;
    }

    const pending = onboarding.pendingConnector;

    if (pending === null) {
      this.logger.warn(
        `AWAITING_CALLBACK_PARK_NOT_RECORDED onboardingId=${onboarding.id} ` +
          `connectorId=${input.connectorId} step=${onboarding.currentStep}`,
      );

      return undefined;
    }

    return this.resolvePersisted(onboarding, step.connectors, pending, input.connectorId);
  }

  /**
   * Finds the onboarding parked at a provider under `providerReference`. The expressions match
   * the partial index on `pending_connector` exactly. More than one match is a correlation the
   * engine cannot decide, so it resolves to nothing (ids only in the log).
   */
  async findConnectorByReference(
    input: AwaitingCallbackConnectorReferenceInput,
  ): Promise<AwaitingCallbackConnectorResolution | undefined> {
    const onboardings = await this.onboardingsRepository
      .createQueryBuilder('onboarding')
      .where(UNFINISHED_ONBOARDING_SQL)
      .andWhere("(onboarding.pending_connector->>'connectorId') = :connectorId", {
        connectorId: input.connectorId,
      })
      .andWhere("(onboarding.pending_connector->>'providerReference') = :providerReference", {
        providerReference: input.providerReference,
      })
      .getMany();

    if (onboardings.length === 0) {
      return undefined;
    }

    if (onboardings.length > 1) {
      this.logger.warn(
        `KYC_CALLBACK_REFERENCE_AMBIGUOUS connectorId=${input.connectorId} ` +
          `onboardingIds=${onboardings.map((onboarding) => onboarding.id).join(',')}`,
      );

      return undefined;
    }

    const [onboarding] = onboardings;
    const pending = onboarding.pendingConnector;

    if (pending === null || onboarding.currentStep === null) {
      return undefined;
    }

    const workflow = await this.workflowRegistryService.getByVersionId(
      onboarding.workflowVersionId,
    );
    const step = workflow.findStep(onboarding.currentStep);

    if (!step) {
      return undefined;
    }

    return this.resolvePersisted(onboarding, step.connectors, pending, input.connectorId);
  }

  /**
   * True when another unfinished onboarding of the customer holds a verification open: parked on
   * this connector, or in a retry verdict (which clears the park while the person resubmits) from
   * any KYC connector. The rows are loaded through the repository and judged in code, because
   * `context` may be encrypted and only the entity transformer can read it.
   */
  async hasOpenVerification(input: OpenVerificationInput): Promise<boolean> {
    const others = await this.onboardingsRepository
      .createQueryBuilder('onboarding')
      .where('onboarding.customer_id = :customerId', { customerId: input.customerId })
      .andWhere('onboarding.id <> :excludeOnboardingId', {
        excludeOnboardingId: input.excludeOnboardingId,
      })
      .andWhere(UNFINISHED_ONBOARDING_SQL)
      .getMany();

    return others.some(
      (onboarding) =>
        onboarding.pendingConnector?.connectorId === input.connectorId ||
        onboarding.context[KYC_OUTCOME_FIELD] === KYC_RETRY_OUTCOME,
    );
  }

  private resolvePersisted(
    onboarding: OnboardingEntity,
    declarations: readonly NormalizedWorkflowConnectorDeclaration[],
    pending: ConnectorPendingExecution,
    connectorId: string,
  ): AwaitingCallbackConnectorResolution | undefined {
    if (pending.connectorId !== connectorId) {
      return undefined;
    }

    const slot = declarations.find((declaration) => declaration.order === pending.connectorOrder);

    if (!slot) {
      return undefined;
    }

    // The park happened on the provider the slot named then. When an operator has switched the
    // slot's primary since, that provider is no longer in the chain; the primary's authored
    // config and field mapping are provider-neutral and survive the switch, so they stand in.
    const connector =
      [slot, ...slot.fallbacks].find((candidate) => candidate.id === pending.connectorId) ??
      ({ ...slot, id: pending.connectorId } satisfies NormalizedWorkflowConnectorFallback);

    return {
      connectorOrder: pending.connectorOrder,
      onboarding,
      connector,
      pendingConnector: pending,
    };
  }
}
