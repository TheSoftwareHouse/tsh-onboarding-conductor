import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type {
  NormalizedWorkflowConnectorDeclaration,
  NormalizedWorkflowConnectorFallback,
} from '@tsh/ddl-schema';
import type { ConnectorPendingExecution } from '../ports/connector-execution-result';
import { OnboardingEntity } from '../../onboardings/entity/onboarding.entity';
import type { WorkflowDefinitionResponseDto } from '../../workflows/dto/workflow-definition.response.dto';
import { WorkflowRegistryService } from '../../workflows/workflow-registry.service';
import { KYC_OUTCOME_FIELD, type KycOutcome } from '../adapters/built-in/kyc/kyc-contract';

/** The `kycOutcome` a retry verdict leaves in an onboarding's context. */
const KYC_RETRY_OUTCOME = 'retry' satisfies KycOutcome;

/** The `type` a connector declaration carries when it is a KYC provider. */
const KYC_CONNECTOR_TYPE = 'kyc';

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
   * this connector, or in a retry verdict (which clears the park while the person resubmits) whose
   * current step can still lead to a KYC step. Nothing clears `kycOutcome`, so a retry routed past
   * every KYC step (to manual review, say) and then approved no longer holds anything open. The
   * rows are loaded through the repository and judged in code, because `context` may be encrypted
   * and only the entity transformer can read it.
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

    for (const onboarding of others) {
      if (
        onboarding.pendingConnector?.connectorId === input.connectorId ||
        (onboarding.context[KYC_OUTCOME_FIELD] === KYC_RETRY_OUTCOME &&
          (await this.canStillReachKyc(onboarding)))
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Whether the onboarding's current step, itself included, can reach a step bound to a KYC
   * connector (a fallback counts) over the compiled workflow's transitions. A workflow version or
   * step that cannot be found counts as reachable: refusing a submit is the safe error, and the
   * log carries ids only.
   */
  private async canStillReachKyc(onboarding: OnboardingEntity): Promise<boolean> {
    if (onboarding.currentStep === null) {
      return false;
    }

    let steps: WorkflowDefinitionResponseDto['steps'];

    try {
      const workflow = await this.workflowRegistryService.getByVersionId(
        onboarding.workflowVersionId,
      );

      steps = workflow.describeDefinition().steps;
    } catch {
      this.logger.warn(
        `KYC_RETRY_WORKFLOW_NOT_FOUND onboardingId=${onboarding.id} ` +
          `workflowVersionId=${onboarding.workflowVersionId}`,
      );

      return true;
    }

    const stepsByName = new Map(steps.map((step) => [step.name, step]));

    if (!stepsByName.has(onboarding.currentStep)) {
      this.logger.warn(
        `KYC_RETRY_STEP_NOT_FOUND onboardingId=${onboarding.id} step=${onboarding.currentStep}`,
      );

      return true;
    }

    const visited = new Set<string>();
    const pending = [onboarding.currentStep];

    for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
      const step = stepsByName.get(name);

      if (!step || visited.has(name)) {
        continue;
      }

      visited.add(name);

      if (
        step.connectors.some((connector) =>
          [connector, ...connector.fallbacks].some(
            (candidate) => candidate.type === KYC_CONNECTOR_TYPE,
          ),
        )
      ) {
        return true;
      }

      for (const transition of step.transitions) {
        pending.push(transition.target ?? name);
      }
    }

    return false;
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
