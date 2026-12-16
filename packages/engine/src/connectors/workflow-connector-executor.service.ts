import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE,
  NormalizedWorkflowConnectorDeclaration,
  NormalizedWorkflowConnectorFallback,
} from '@tsh/ddl-schema';
import { DataSource } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import {
  stampAuditEvent,
  type ConnectorFailureAuditAction,
  type CustomerDataDeliveryFailedAuditMetadata,
  type ConnectorFailureAuditMetadata,
  type ConnectorOutcomeAuditAction,
  type ConnectorOutcomeAuditMetadata,
} from '../audit/audit.types';
import { CONNECTOR_ADAPTER_SCOPES, type ConnectorAdapterScopes } from './connector-adapter-scope';
import {
  CONNECTOR_MOCK_SUBSTITUTIONS,
  type ConnectorMockSubstitutions,
} from './connector-mock-substitution';
import { ConnectorAdapterNotRegisteredError } from './errors/connector-adapter-not-registered.error';
import { ConnectorErrorHandlerInvalidActionError } from './errors/connector-error-handler-invalid-action.error';
import { ConnectorErrorHandlerNotRegisteredError } from './errors/connector-error-handler-not-registered.error';
import { ConnectorPayloadFieldNotFoundError } from './errors/connector-payload-field-not-found.error';
import { ConnectorTypeMismatchError } from './errors/connector-type-mismatch.error';
import { DuplicateConnectorAdapterRegistrationError } from './errors/duplicate-connector-adapter-registration.error';
import {
  CONNECTOR_ADAPTER_COLLECTION,
  type ConnectorAdapter,
  type ConnectorExecutionContext,
  type ConnectorAdapterCollection,
} from './ports/connector-adapter.port';
import {
  CONNECTOR_ERROR_HANDLER_COLLECTION,
  ConnectorFailureAction,
  DEFAULT_CONNECTOR_ERROR_HANDLER_ID,
  FIRST_CONNECTOR_ATTEMPT,
  type ConnectorErrorHandler,
  type ConnectorErrorHandlerCollection,
  type ConnectorFailure,
} from './ports/connector-error-handler.port';
import { CustomerDataDeliveryFailedException } from './errors/customer-data-delivery-failed.exception';
import { ConnectorExecutionResult } from './ports/connector-execution-result';
import type { CustomerDataDelivery } from './ports/customer-data-delivery';
import type {
  ConnectorAdapterSummary,
  ConnectorExecutionPort,
} from './ports/connector-execution.port';

/**
 * How long one connector slot — a primary and every fallback behind it — may spend waiting
 * between attempts, however generous the policies its document declares. The connector chain runs
 * inside the onboarding submit's transaction, so waiting here holds an HTTP request and a pooled
 * database connection open; per-declaration bounds alone would multiply along a chain.
 */
export const MAX_CONNECTOR_SLOT_RETRY_DELAY_MS = 20_000;

/**
 * How many scheduled audit writes may be in flight before further ones are dropped. Each write
 * acquires its own pooled connection (see `scheduleConnectorFailureAudit`) and nothing awaits it,
 * so without a cap a provider outage — the condition this whole feature exists for — would let
 * failing submits queue acquires faster than the pool retires them, and `pg`'s default
 * `connectionTimeoutMillis: 0` never gives one up. Dropping the excess keeps a best-effort
 * observation from competing with the request traffic it is only describing.
 */
export const MAX_PENDING_CONNECTOR_FAILURE_AUDITS = 100;

/** How long shutdown waits for scheduled audit writes to drain before giving up on them. */
const CONNECTOR_FAILURE_AUDIT_FLUSH_TIMEOUT_MS = 5000;

/** Reasons the executor overrides a handler's decision rather than trusting its arithmetic. */
const CONNECTOR_FAILURE_OVERRIDE = {
  ATTEMPTS_EXHAUSTED: 'attempts_exhausted',
  /** The slot has spent `MAX_CONNECTOR_SLOT_RETRY_DELAY_MS` waiting and may not wait again. */
  RETRY_DELAY_BUDGET_EXHAUSTED: 'retry_delay_budget_exhausted',
  FALLBACK_UNAVAILABLE: 'fallback_unavailable',
  /** The handler returned a string outside `ConnectorFailureAction` — a handler-authoring bug. */
  INVALID_HANDLER_ACTION: 'invalid_handler_action',
} as const;

/** The audit action recorded for each decision the executor ends up acting on. */
const CONNECTOR_FAILURE_AUDIT_ACTION: Record<ConnectorFailureAction, ConnectorFailureAuditAction> =
  {
    [ConnectorFailureAction.RETRY]: 'connector.failure_retried',
    [ConnectorFailureAction.FALLBACK]: 'connector.failure_fell_back',
    [ConnectorFailureAction.CONTINUE]: 'connector.failure_ignored',
    [ConnectorFailureAction.PROPAGATE]: 'connector.failure_propagated',
  };

/** Every action a handler may legitimately return — what a decision is checked against before the
 *  executor acts on it, so a third-party handler cannot smuggle an out-of-contract string past the
 *  audit lookup (see `ConnectorErrorHandlerInvalidActionError`). */
const CONNECTOR_FAILURE_ACTIONS: readonly ConnectorFailureAction[] =
  Object.values(ConnectorFailureAction);

/**
 * One connector slot mid-flight: the providers declared for it in order — the primary first, then
 * its fallback chain — the handler governing all of them, and how much waiting the slot has spent
 * so far. Carried through the attempt loop so a decision knows which provider it is repeating or
 * moving on from, and how much of the slot's delay budget is left.
 */
type ConnectorSlotExecution = {
  readonly chain: readonly NormalizedWorkflowConnectorFallback[];
  readonly handler: ConnectorErrorHandler;
  readonly context: Readonly<Record<string, unknown>>;
  readonly execution: ConnectorExecutionContext;
  spentDelayMs: number;
};

/** What `buildPayload` resolves for one attempt: the mapped payload and, per field, which context
 *  key it came from. */
type ConnectorPayloadBuild = {
  payload: Record<string, unknown>;
  payloadFieldSources: Record<string, string>;
};

/** What must be resolved before a connector may be called at all - adapter lookup, payload mapping
 *  and the async-capability check. Each of these is an authoring mistake, not a connector failure
 *  (see `attemptDeclaration`), so a failure here is recorded as `connector.execution_unavailable`
 *  by `prepareConnectorAttempt` and re-thrown unchanged, never routed through the error-handler
 *  chain. */
type ConnectorAttemptPreparation = {
  adapter: ConnectorAdapter;
  payloadBuild: ConnectorPayloadBuild;
};

@Injectable()
export class WorkflowConnectorExecutorService implements ConnectorExecutionPort, OnModuleDestroy {
  private readonly logger = new Logger(WorkflowConnectorExecutorService.name);
  /**
   * Audit writes scheduled but not yet settled. Bounded by
   * `MAX_PENDING_CONNECTOR_FAILURE_AUDITS`, and drained by `flushConnectorFailureAudits` — on
   * shutdown, and in tests as a deterministic point to wait for rather than a sleep. See
   * `scheduleConnectorFailureAudit`.
   */
  private readonly pendingConnectorFailureAudits = new Set<Promise<void>>();

  constructor(
    @Inject(CONNECTOR_ADAPTER_COLLECTION)
    private readonly connectors: ConnectorAdapterCollection,
    @Inject(CONNECTOR_ERROR_HANDLER_COLLECTION)
    private readonly errorHandlers: ConnectorErrorHandlerCollection,
    private readonly auditService: AuditService,
    private readonly dataSource: DataSource,
    /**
     * Sends a declared connector type to the mock standing in for it, so a workflow declaring
     * `twilio_sms_otp` reaches the fixture without any test-only declaration.
     */
    @Optional()
    @Inject(CONNECTOR_MOCK_SUBSTITUTIONS)
    private readonly mockSubstitutions: ConnectorMockSubstitutions = new Map(),
    /** Which group registered each adapter; an adapter it does not list reports `users`. */
    @Optional()
    @Inject(CONNECTOR_ADAPTER_SCOPES)
    private readonly adapterScopes: ConnectorAdapterScopes = new Map(),
  ) {}

  async execute(
    declarations: readonly NormalizedWorkflowConnectorDeclaration[],
    context: Readonly<Record<string, unknown>>,
    execution: ConnectorExecutionContext,
  ): Promise<ConnectorExecutionResult> {
    return this.executeNext(declarations, context, execution, Number.NEGATIVE_INFINITY);
  }

  async resume(
    declarations: readonly NormalizedWorkflowConnectorDeclaration[],
    context: Readonly<Record<string, unknown>>,
    execution: ConnectorExecutionContext,
    completedConnectorOrder: number,
    resolvedResult: ConnectorExecutionResult,
  ): Promise<ConnectorExecutionResult> {
    return this.executeNext(
      declarations,
      context,
      execution,
      completedConnectorOrder,
      resolvedResult,
    );
  }

  /**
   * A declaration names its adapter by `id` and repeats the adapter's capability as its `type`.
   * A repeated value that disagrees with the adapter is an authoring mistake, and the adapter is
   * the authority, so it fails startup rather than leaving the workflow document lying about what
   * it calls. An unregistered id still fails at execution time, as it always has.
   *
   * A declaration's `errorHandler` (defaulting to `fallback_on_error`) must resolve to a
   * registered handler, and every entry of its fallback chain is validated exactly like a primary:
   * same adapter-`type` agreement, then the adapter's own `validateDeclaration`. A chain entry
   * carries no `errorHandler` of its own, so the whole slot is validated in one pass rather than a
   * duplicated loop body.
   */
  validateDeclarations(declarations: readonly NormalizedWorkflowConnectorDeclaration[]): void {
    for (const declaration of declarations) {
      this.getErrorHandler(declaration.errorHandler ?? DEFAULT_CONNECTOR_ERROR_HANDLER_ID);

      for (const candidate of [declaration, ...declaration.fallbacks]) {
        const adapter = this.findAdapter(candidate.id);

        if (adapter !== undefined && adapter.type !== candidate.type) {
          throw new ConnectorTypeMismatchError(candidate.id, candidate.type, adapter.type);
        }

        // A fallback inherits the primary's `async`, but only its own adapter's capability
        // decides whether that holds up. Checked here, at boot, so an `async: true` primary
        // paired with a non-callback-capable fallback fails the boot rather than surfacing as a
        // bare Error out of the `FALLBACK` branch — masking the primary's real failure at exactly
        // the moment the fallback was meant to rescue the onboarding.
        if (
          candidate !== declaration &&
          candidate.async === true &&
          adapter !== undefined &&
          adapter.supportsAsyncCallback !== true
        ) {
          throw new Error(
            `Async callback is not supported for fallback connector id=${candidate.id} and connector name=${candidate.name}`,
          );
        }

        adapter?.validateDeclaration?.(candidate);
      }
    }
  }

  listAdapters(): readonly ConnectorAdapterSummary[] {
    return this.connectors.map((adapter) => ({
      id: adapter.id,
      type: adapter.type,
      supportsAsyncCallback: adapter.supportsAsyncCallback === true,
      scope: this.adapterScopes.get(adapter.id) ?? 'users',
      callbackFields: adapter.callbackFields ?? [],
    }));
  }

  findAdapterById(
    connectorId: string,
  ): Required<Pick<ConnectorAdapter, 'id' | 'mapCallbackResult'>> & ConnectorAdapter {
    const adapter = this.getAdapter(connectorId);

    if (adapter.supportsAsyncCallback !== true || typeof adapter.mapCallbackResult !== 'function') {
      throw new Error(`Callback mapping is not supported for connector id=${connectorId}`);
    }

    return adapter as Required<Pick<ConnectorAdapter, 'id' | 'mapCallbackResult'>> &
      ConnectorAdapter;
  }

  private async executeNext(
    declarations: readonly NormalizedWorkflowConnectorDeclaration[],
    context: Readonly<Record<string, unknown>>,
    execution: ConnectorExecutionContext,
    resolvedConnectorOrder: number,
    resolvedResult?: ConnectorExecutionResult,
  ): Promise<ConnectorExecutionResult> {
    const orderedDeclarations = [...declarations].sort((left, right) => left.order - right.order);
    let lastAcceptedResult: ConnectorExecutionResult | null = null;
    const customerDataDeliveries: CustomerDataDelivery[] = [];

    for (const declaration of orderedDeclarations) {
      if (declaration.order < resolvedConnectorOrder) {
        continue;
      }

      if (declaration.order === resolvedConnectorOrder) {
        if (!resolvedResult) {
          continue;
        }

        if (!resolvedResult.isAccepted()) {
          return resolvedResult;
        }

        continue;
      }

      const slot: ConnectorSlotExecution = {
        chain: [declaration, ...declaration.fallbacks],
        handler: this.resolveConnectorHandler(execution, declaration),
        context,
        execution,
        spentDelayMs: 0,
      };
      const result = await this.attemptDeclaration(slot, 0, FIRST_CONNECTOR_ATTEMPT);

      if (!result.isAccepted()) {
        // Earlier slots already delivered. A rejection or an invalid outcome still moves the
        // onboarding, so it reports them for the submit to record; a park applies nothing.
        return customerDataDeliveries.length > 0 && !result.isPending()
          ? result.withCustomerDataDeliveries(customerDataDeliveries)
          : result;
      }

      customerDataDeliveries.push(...(result.customerDataDeliveries ?? []));
      lastAcceptedResult = result;
    }

    if (!lastAcceptedResult) {
      return ConnectorExecutionResult.accepted();
    }

    // The outcome of the step carries every delivery its slots made, not only the last slot's.
    if (customerDataDeliveries.length > 0) {
      return ConnectorExecutionResult.accepted(lastAcceptedResult.metadata, customerDataDeliveries);
    }

    return lastAcceptedResult;
  }

  /**
   * One attempt at one link of a slot's chain — the primary at index 0, a fallback once a handler
   * decided to move on. Adapter resolution, payload building and the `supportsAsyncCallback`
   * assertion all run before the `try`: each is an authoring mistake, not a connector failure, and
   * routing it through a handler would hide it behind a fallback. `adapter.execute(...)` is the
   * only thing that may fail into the handler, so it — and the deterministic conversion of its
   * result into a `pending` on an `async` declaration — stay inside the `try`, keeping the success
   * and failure paths explicit rather than assigning a `let` that is read again after the `catch`.
   */
  private async attemptDeclaration(
    slot: ConnectorSlotExecution,
    chainIndex: number,
    attempt: number,
  ): Promise<ConnectorExecutionResult> {
    const declaration = slot.chain[chainIndex];
    const { adapter, payloadBuild } = this.prepareConnectorAttempt(slot, declaration);
    const connectorInput = {
      declaration: {
        order: declaration.order,
        config: this.cloneJsonCompatible(declaration.config),
        async: declaration.async === true,
      },
      execution: { ...slot.execution },
      context: { ...slot.context },
      payload: { ...payloadBuild.payload },
      payloadFieldSources: { ...payloadBuild.payloadFieldSources },
    };

    try {
      const executionResult = await adapter.execute(connectorInput);

      if (executionResult.isRejected() || executionResult.isInvalidData()) {
        this.scheduleConnectorResultAudit(slot, declaration, executionResult);
      }

      if (declaration.async !== true || !executionResult.isAccepted()) {
        if (
          executionResult.isAccepted() &&
          adapter.type === CUSTOMER_DATA_DELIVERY_CONNECTOR_TYPE
        ) {
          // The adapter actually used, which a fallback or a mock substitution may make differ
          // from the declared id.
          const keptData = executionResult.getKeptCustomerData();

          return ConnectorExecutionResult.accepted(executionResult.metadata, [
            {
              connectorName: declaration.name,
              connectorId: adapter.id,
              deliveredAt: new Date(),
              ...(keptData ? { keptData } : {}),
            },
          ]);
        }

        return executionResult;
      }

      const providerReference = executionResult.metadata?.providerReference;

      return ConnectorExecutionResult.pending({
        connectorName: declaration.name,
        connectorId: declaration.id,
        connectorOrder: declaration.order,
        ...(typeof providerReference === 'string' ? { providerReference } : {}),
      });
    } catch (error) {
      return this.handleConnectorFailure(slot, chainIndex, attempt, error);
    }
  }

  /**
   * Resolves the adapter, the mapped payload and the async-capability check for one attempt - the
   * work `attemptDeclaration` used to do inline, before its own `try`. Each of these is an
   * authoring mistake rather than a connector failure (see `attemptDeclaration`'s own comment), so
   * none of it may run through `handleConnectorFailure` and its error-handler chain. A failure here
   * never reached that chain at all, which is exactly why it is recorded separately, as
   * `connector.execution_unavailable`, and re-thrown unchanged rather than swallowed or converted.
   */
  private prepareConnectorAttempt(
    slot: ConnectorSlotExecution,
    declaration: NormalizedWorkflowConnectorFallback,
  ): ConnectorAttemptPreparation {
    try {
      const adapter = this.getAdapter(declaration.id);
      const payloadBuild = this.buildPayload(declaration, slot.context);

      if (declaration.async === true && adapter.supportsAsyncCallback !== true) {
        throw new Error(
          `Async callback is not supported for connector id=${declaration.id} and connector name=${declaration.name}`,
        );
      }

      return { adapter, payloadBuild };
    } catch (error) {
      this.scheduleConnectorExecutionUnavailableAudit(slot.execution, declaration, error);
      throw error;
    }
  }

  /**
   * Resolves a slot's error handler before the chain runs at all - the same "authoring mistake, not
   * a connector failure" reasoning as `prepareConnectorAttempt`, just one level up: an unregistered
   * `errorHandler` id means the slot never gets far enough to attempt its primary connector.
   */
  private resolveConnectorHandler(
    execution: ConnectorExecutionContext,
    declaration: NormalizedWorkflowConnectorDeclaration,
  ): ConnectorErrorHandler {
    try {
      return this.getErrorHandler(declaration.errorHandler ?? DEFAULT_CONNECTOR_ERROR_HANDLER_ID);
    } catch (error) {
      this.scheduleConnectorExecutionUnavailableAudit(execution, declaration, error);
      throw error;
    }
  }

  /**
   * Asks the slot's handler what to do with a thrown error, then acts on it. A `retry` past the
   * declaration's own `retry.maxAttempts` or past the slot's waiting budget, a `fallback` with
   * nothing left in the chain, and an out-of-contract action a handler returns are all overridden
   * to `propagate` rather than trusted — the executor is the loop guard and the contract's
   * gatekeeper, the handler is only the policy. Exactly one audit row and one application-log line
   * are written per decision, naming the *effective* action (post-override) so the two agree.
   */
  private async handleConnectorFailure(
    slot: ConnectorSlotExecution,
    chainIndex: number,
    attempt: number,
    error: unknown,
  ): Promise<ConnectorExecutionResult> {
    const declaration = slot.chain[chainIndex];
    const fallback = slot.chain[chainIndex + 1];
    const failure: ConnectorFailure = {
      declaration,
      execution: slot.execution,
      error,
      status: error instanceof HttpException ? error.getStatus() : undefined,
      attempt,
      retry: declaration.retry,
      fallbackAvailable: fallback !== undefined,
    };
    const rawDecision = slot.handler.handle(failure);
    const decisionIsValid = CONNECTOR_FAILURE_ACTIONS.includes(rawDecision);

    if (!decisionIsValid) {
      this.logger.error(
        new ConnectorErrorHandlerInvalidActionError(slot.handler.id, rawDecision).message,
      );
    }

    const decision = decisionIsValid ? rawDecision : ConnectorFailureAction.PROPAGATE;
    const retrying = decision === ConnectorFailureAction.RETRY;
    const attemptsExhausted = retrying && attempt >= declaration.retry.maxAttempts;
    const delayBudgetExhausted =
      retrying &&
      !attemptsExhausted &&
      slot.spentDelayMs + declaration.retry.delayMs > MAX_CONNECTOR_SLOT_RETRY_DELAY_MS;
    const fallbackUnavailable =
      decision === ConnectorFailureAction.FALLBACK && !failure.fallbackAvailable;
    const action =
      attemptsExhausted || delayBudgetExhausted || fallbackUnavailable
        ? ConnectorFailureAction.PROPAGATE
        : decision;
    const override = attemptsExhausted
      ? CONNECTOR_FAILURE_OVERRIDE.ATTEMPTS_EXHAUSTED
      : delayBudgetExhausted
        ? CONNECTOR_FAILURE_OVERRIDE.RETRY_DELAY_BUDGET_EXHAUSTED
        : fallbackUnavailable
          ? CONNECTOR_FAILURE_OVERRIDE.FALLBACK_UNAVAILABLE
          : !decisionIsValid
            ? CONNECTOR_FAILURE_OVERRIDE.INVALID_HANDLER_ACTION
            : undefined;

    this.logConnectorFailureWarning(failure, slot.handler, action, override, fallback, chainIndex);
    this.scheduleConnectorFailureAudit(
      failure,
      slot.handler,
      action,
      override,
      fallback,
      chainIndex,
    );

    if (action === ConnectorFailureAction.RETRY) {
      // Waited before the repeat rather than after the failure, so a decision the executor ends up
      // overriding never costs an onboarding a delay it did not need.
      if (declaration.retry.delayMs > 0) {
        slot.spentDelayMs += declaration.retry.delayMs;
        await delay(declaration.retry.delayMs);
      }

      return this.attemptDeclaration(slot, chainIndex, attempt + 1);
    }

    if (action === ConnectorFailureAction.FALLBACK) {
      return this.attemptDeclaration(slot, chainIndex + 1, FIRST_CONNECTOR_ATTEMPT);
    }

    if (action === ConnectorFailureAction.CONTINUE) {
      return ConnectorExecutionResult.accepted();
    }

    if (error instanceof CustomerDataDeliveryFailedException) {
      this.scheduleCustomerDataDeliveryFailedAudit(slot.execution, declaration, error);
    }

    throw error;
  }

  /**
   * Logs one application-log line for a decision the executor is about to act on: the failing
   * connector, which of its attempts this was, the handler, the action and — on a `fallback` — the
   * connector taking over and its position in the chain, so an operator reading logs sees how far
   * down the chain an onboarding got and not only that it fell back.
   */
  private logConnectorFailureWarning(
    failure: ConnectorFailure,
    handler: ConnectorErrorHandler,
    action: ConnectorFailureAction,
    override: string | undefined,
    fallback: NormalizedWorkflowConnectorFallback | undefined,
    chainIndex: number,
  ): void {
    const errorMessage =
      failure.error instanceof Error ? failure.error.message : String(failure.error);
    const fallbackDetail =
      action === ConnectorFailureAction.FALLBACK && fallback
        ? ` fallbackConnectorId=${fallback.id} fallbackConnectorName=${fallback.name} fallbackPosition=${chainIndex + 1}`
        : '';
    const retryDetail =
      action === ConnectorFailureAction.RETRY ? ` retryDelayMs=${failure.retry.delayMs}` : '';

    this.logger.warn(
      `Connector failure: onboarding=${failure.execution.onboardingId} step=${failure.execution.stepName} ` +
        `connectorId=${failure.declaration.id} connectorName=${failure.declaration.name} ` +
        `attempt=${failure.attempt}/${failure.retry.maxAttempts} ` +
        `handler=${handler.id} action=${action}${override ? ` (${override})` : ''}${retryDetail}${fallbackDetail}: ${errorMessage}`,
    );
  }

  /**
   * Schedules a decision's audit write rather than awaiting it inside the connector chain. The
   * chain runs *inside* `OnboardingsService`'s own `dataSource.transaction(...)`, which already
   * holds one of the pool's connections; awaiting a second acquire here — as this used to — is
   * hold-and-wait on the same pool, and with `pg`'s defaults (`max: 10`,
   * `connectionTimeoutMillis: 0`, which waits forever) enough concurrent failures deadlock the
   * engine permanently while holding row locks. Firing the write instead lets the submit's
   * transaction commit or roll back — releasing its connection — before the queued acquire
   * proceeds, while the row still lands in its own transaction (`AuditService.logConnectorFailure`
   * opens one) and still survives a rolled-back submit. A write that itself rejects is caught
   * right here, logged, and never surfaces as an unhandled rejection or changes the chain's
   * outcome. `flushConnectorFailureAudits` gives a caller — a test, chiefly — a deterministic
   * point to wait for every write scheduled so far, instead of a sleep.
   */
  private scheduleConnectorFailureAudit(
    failure: ConnectorFailure,
    handler: ConnectorErrorHandler,
    action: ConnectorFailureAction,
    override: string | undefined,
    fallback: NormalizedWorkflowConnectorFallback | undefined,
    chainIndex: number,
  ): void {
    if (this.pendingConnectorFailureAudits.size >= MAX_PENDING_CONNECTOR_FAILURE_AUDITS) {
      this.logger.error(
        `Dropped connector failure audit for onboarding=${failure.execution.onboardingId} ` +
          `step=${failure.execution.stepName} connectorId=${failure.declaration.id}: ` +
          `${MAX_PENDING_CONNECTOR_FAILURE_AUDITS} writes are already in flight`,
      );

      return;
    }

    // Taken here, at the decision, not inside the write: the writes below run concurrently, so a
    // row stamped when it reached the database would sit in the trail wherever it won that race.
    const stamp = stampAuditEvent();
    const metadata: ConnectorFailureAuditMetadata = {
      stepName: failure.execution.stepName,
      connectorId: failure.declaration.id,
      connectorName: failure.declaration.name,
      connectorOrder: failure.declaration.order,
      errorHandler: handler.id,
      attempt: failure.attempt,
      errorName: failure.error instanceof Error ? failure.error.name : 'UnknownError',
    };

    if (failure.status !== undefined) {
      metadata.status = failure.status;
    }

    if (action === ConnectorFailureAction.FALLBACK && fallback) {
      metadata.fallbackConnectorId = fallback.id;
      metadata.fallbackConnectorName = fallback.name;
      // 1-based among the declared fallbacks: the primary sits at chain index 0.
      metadata.fallbackPosition = chainIndex + 1;
    }

    if (action === ConnectorFailureAction.RETRY && failure.retry.delayMs > 0) {
      metadata.retryDelayMs = failure.retry.delayMs;
    }

    if (override !== undefined) {
      metadata.override = override;
    }

    const write = this.auditService
      .logConnectorFailure(this.dataSource, {
        action: CONNECTOR_FAILURE_AUDIT_ACTION[action],
        resourceId: failure.execution.onboardingId,
        metadata,
        stamp,
      })
      .then(
        () => undefined,
        (auditError: unknown) => {
          this.logger.error(
            `Failed to record connector failure audit for onboarding=${failure.execution.onboardingId}: ` +
              `${auditError instanceof Error ? auditError.message : String(auditError)}`,
          );
        },
      );

    this.pendingConnectorFailureAudits.add(write);
    void write.finally(() => this.pendingConnectorFailureAudits.delete(write));
  }

  /**
   * Schedules one `connector.*` outcome write - a pre-chain failure that never reached the
   * error-handler chain, or a non-accepted result an adapter returned instead of throwing - onto
   * the same bounded, fire-and-forget machinery `scheduleConnectorFailureAudit` uses: the same
   * `pendingConnectorFailureAudits` set, the same `MAX_PENDING_CONNECTOR_FAILURE_AUDITS` cap, and
   * the same drain on `onModuleDestroy`. One bound covers both families rather than two, since both
   * exist for the same reason - a provider outage must not let a best-effort observation compete
   * with request traffic for the connection pool.
   */
  private scheduleConnectorOutcomeAudit(
    execution: ConnectorExecutionContext,
    declaration: NormalizedWorkflowConnectorFallback,
    action: ConnectorOutcomeAuditAction,
    detail: Pick<ConnectorOutcomeAuditMetadata, 'errorName' | 'reason' | 'fieldErrors'>,
  ): void {
    if (this.pendingConnectorFailureAudits.size >= MAX_PENDING_CONNECTOR_FAILURE_AUDITS) {
      this.logger.error(
        `Dropped connector outcome audit for onboarding=${execution.onboardingId} ` +
          `step=${execution.stepName} connectorId=${declaration.id} action=${action}: ` +
          `${MAX_PENDING_CONNECTOR_FAILURE_AUDITS} writes are already in flight`,
      );

      return;
    }

    const stamp = stampAuditEvent();
    const metadata: ConnectorOutcomeAuditMetadata = {
      stepName: execution.stepName,
      connectorId: declaration.id,
      connectorName: declaration.name,
      connectorOrder: declaration.order,
      ...detail,
    };

    const write = this.auditService
      .logConnectorOutcome(this.dataSource, {
        action,
        resourceId: execution.onboardingId,
        metadata,
        stamp,
      })
      .then(
        () => undefined,
        (auditError: unknown) => {
          this.logger.error(
            `Failed to record connector outcome audit for onboarding=${execution.onboardingId}: ` +
              `${auditError instanceof Error ? auditError.message : String(auditError)}`,
          );
        },
      );

    this.pendingConnectorFailureAudits.add(write);
    void write.finally(() => this.pendingConnectorFailureAudits.delete(write));
  }

  /**
   * Records `customer_data.delivery_failed` for a delivery failure the chain gave up on, on the
   * same bounded, fire-and-forget machinery as the `connector.*` rows. Value-free: the reason and
   * the endpoint's status, never its response or URL.
   */
  private scheduleCustomerDataDeliveryFailedAudit(
    execution: ConnectorExecutionContext,
    declaration: NormalizedWorkflowConnectorFallback,
    error: CustomerDataDeliveryFailedException,
  ): void {
    if (this.pendingConnectorFailureAudits.size >= MAX_PENDING_CONNECTOR_FAILURE_AUDITS) {
      this.logger.error(
        `Dropped customer data delivery failure audit for onboarding=${execution.onboardingId} ` +
          `step=${execution.stepName} connectorId=${declaration.id}: ` +
          `${MAX_PENDING_CONNECTOR_FAILURE_AUDITS} writes are already in flight`,
      );

      return;
    }

    const stamp = stampAuditEvent();
    const metadata: CustomerDataDeliveryFailedAuditMetadata = {
      stepName: execution.stepName,
      connectorId: declaration.id,
      reason: error.reason,
    };

    if (error.upstreamStatus !== undefined) {
      metadata.status = error.upstreamStatus;
    }

    const write = this.auditService
      .logCustomerDataDeliveryFailed(this.dataSource, {
        resourceId: execution.onboardingId,
        metadata,
        stamp,
      })
      .then(
        () => undefined,
        (auditError: unknown) => {
          this.logger.error(
            `Failed to record customer data delivery failure audit for onboarding=${execution.onboardingId}: ` +
              `${auditError instanceof Error ? auditError.message : String(auditError)}`,
          );
        },
      );

    this.pendingConnectorFailureAudits.add(write);
    void write.finally(() => this.pendingConnectorFailureAudits.delete(write));
  }

  /** Records a pre-chain failure - one thrown before the error-handler chain could ever run - as
   *  `connector.execution_unavailable`. Never the exception message, only its class name. */
  private scheduleConnectorExecutionUnavailableAudit(
    execution: ConnectorExecutionContext,
    declaration: NormalizedWorkflowConnectorFallback,
    error: unknown,
  ): void {
    this.scheduleConnectorOutcomeAudit(execution, declaration, 'connector.execution_unavailable', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
    });
  }

  /**
   * Records a non-accepted result an adapter returned instead of throwing - `connector.rejected`
   * as `connector.result_rejected`, its declared, value-free reason; `connector.invalid-data` as
   * `connector.result_invalid_data`, its value-free field -> reason-code map. Every other status
   * (`accepted`, `invalid`, `pending`) is a legitimate outcome, not a refusal, and is left alone.
   */
  private scheduleConnectorResultAudit(
    slot: ConnectorSlotExecution,
    declaration: NormalizedWorkflowConnectorFallback,
    result: ConnectorExecutionResult,
  ): void {
    if (result.isRejected()) {
      this.scheduleConnectorOutcomeAudit(slot.execution, declaration, 'connector.result_rejected', {
        reason: result.reason,
      });

      return;
    }

    if (result.isInvalidData()) {
      this.scheduleConnectorOutcomeAudit(
        slot.execution,
        declaration,
        'connector.result_invalid_data',
        { fieldErrors: result.errors },
      );
    }
  }

  /**
   * Drains the scheduled writes on shutdown, so a decision recorded moments before the process
   * stops is not lost with it. Bounded: the connector chain never waits on these writes, and a
   * write blocked on a starved pool must not hold shutdown open either — the audit contract calls
   * this family best effort.
   */
  async onModuleDestroy(): Promise<void> {
    await this.flushConnectorFailureAudits(CONNECTOR_FAILURE_AUDIT_FLUSH_TIMEOUT_MS);
  }

  /**
   * Waits for every connector-failure audit write scheduled so far to settle, optionally giving
   * up after `timeoutMs`. Called on shutdown with a bound; tests call it without one as a
   * deterministic point to assert against instead of a sleep. The connector chain itself never
   * calls it — the whole point of scheduling (see `scheduleConnectorFailureAudit`) is that it
   * does not wait on these writes.
   */
  async flushConnectorFailureAudits(timeoutMs?: number): Promise<void> {
    const settled = Promise.all(this.pendingConnectorFailureAudits).then(() => undefined);

    if (timeoutMs === undefined) {
      return settled;
    }

    await Promise.race([
      settled,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs).unref()),
    ]);
  }

  /**
   * A step's connector declaration names the adapter through its `type` field, which carries the
   * adapter's `id` — the DDL kept the field name it has always had, so the argument arrives as a
   * declaration `type` and is matched against `ConnectorAdapter.id`.
   */
  private findAdapter(connectorId: string): ConnectorAdapter | undefined {
    const resolvedId = this.mockSubstitutions.get(connectorId) ?? connectorId;
    const matchingAdapters = this.connectors.filter((connector) => connector.id === resolvedId);

    if (matchingAdapters.length > 1) {
      throw new DuplicateConnectorAdapterRegistrationError(resolvedId);
    }

    return matchingAdapters[0];
  }

  private getAdapter(connectorId: string): ConnectorAdapter {
    const adapter = this.findAdapter(connectorId);

    if (!adapter) {
      throw new ConnectorAdapterNotRegisteredError(
        this.mockSubstitutions.get(connectorId) ?? connectorId,
      );
    }

    return adapter;
  }

  private getErrorHandler(id: string): ConnectorErrorHandler {
    const handler = this.errorHandlers.find((candidate) => candidate.id === id);

    if (!handler) {
      throw new ConnectorErrorHandlerNotRegisteredError(id);
    }

    return handler;
  }

  private buildPayload(
    declaration: NormalizedWorkflowConnectorFallback,
    context: Readonly<Record<string, unknown>>,
  ): ConnectorPayloadBuild {
    const payload: Record<string, unknown> = {};
    const payloadFieldSources: Record<string, string> = {};

    for (const [payloadField, sourceField] of Object.entries(declaration.fieldMapping)) {
      if (!Object.prototype.hasOwnProperty.call(context, sourceField)) {
        throw new ConnectorPayloadFieldNotFoundError(sourceField, declaration.id, declaration.name);
      }

      payload[payloadField] = context[sourceField];
      payloadFieldSources[payloadField] = sourceField;
    }

    // An optional source is one the workflow says may be absent — a field whose `when` did not
    // hold. It is left out of the payload rather than failing the step, so the adapter sees the
    // same shape it would for a document the applicant was never asked for.
    // Tolerates a declaration that omits the map entirely, the same way `async` is optional here.
    for (const [payloadField, sourceField] of Object.entries(
      declaration.optionalFieldMapping ?? {},
    )) {
      if (!Object.prototype.hasOwnProperty.call(context, sourceField)) {
        continue;
      }

      payload[payloadField] = context[sourceField];
      payloadFieldSources[payloadField] = sourceField;
    }

    return { payload, payloadFieldSources };
  }

  private cloneJsonCompatible<T>(value: T): T {
    return structuredClone(value);
  }
}
