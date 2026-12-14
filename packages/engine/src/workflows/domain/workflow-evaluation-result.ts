import type { DocumentExpiry, NormalizedWorkflowTransition } from '@tsh/ddl-schema';
import type { ConnectorPendingExecution } from '../../connectors/ports/connector-execution-result';
import type { CustomerDataDelivery } from '../../connectors/ports/customer-data-delivery';
import type { WorkflowNextState } from './workflow';

export type WorkflowEvaluationStatus =
  | 'accepted'
  | 'parked-async-callback'
  | 'rejected'
  | 'terminal-invalid'
  | 'retryable-invalid-data'
  | 'manual-transition-unavailable'
  | 'unknown-evaluation';

export type WorkflowEvaluationInvalidReason = 'UNKNOWN_STATE';

export type WorkflowEvaluationRejectionReason =
  'ATTEMPTS_EXHAUSTED' | 'CHALLENGE_EXPIRED' | 'CHALLENGE_NOT_FOUND' | 'CONNECTOR_REJECTED';

export type WorkflowEvaluationFieldErrors = Readonly<Record<string, readonly string[]>>;

type WorkflowInvalidProjection = Readonly<{
  appliedStep?: string;
  nextState?: WorkflowNextState;
}>;

type WorkflowTerminalInvalidProjection = Readonly<{
  appliedStep?: string;
  nextState: WorkflowNextState;
}>;

export class WorkflowEvaluationResult {
  readonly acceptedData?: Readonly<Record<string, unknown>>;
  readonly appliedStep?: string;
  readonly nextState?: WorkflowNextState;
  readonly #customerDataDeliveries: readonly CustomerDataDelivery[];
  readonly #documentExpiry: DocumentExpiry | null;
  readonly #status: WorkflowEvaluationStatus;
  readonly #errors: WorkflowEvaluationFieldErrors;
  readonly #reason?: WorkflowEvaluationInvalidReason;
  readonly #rejectionReason?: WorkflowEvaluationRejectionReason;
  readonly #takenTransition?: NormalizedWorkflowTransition;
  readonly #pendingConnector?: ConnectorPendingExecution;

  private constructor(
    status: WorkflowEvaluationStatus,
    acceptedData?: Readonly<Record<string, unknown>>,
    appliedStep?: string,
    nextState?: WorkflowNextState,
    takenTransition?: NormalizedWorkflowTransition,
    pendingConnector?: ConnectorPendingExecution,
    errors: WorkflowEvaluationFieldErrors = {},
    reason?: WorkflowEvaluationInvalidReason,
    rejectionReason?: WorkflowEvaluationRejectionReason,
    customerDataDeliveries: readonly CustomerDataDelivery[] = [],
    documentExpiry: DocumentExpiry | null = null,
  ) {
    this.#customerDataDeliveries = customerDataDeliveries;
    this.#documentExpiry = documentExpiry;
    this.acceptedData = acceptedData;
    this.appliedStep = appliedStep;
    this.nextState = nextState;
    this.#takenTransition = takenTransition;
    this.#pendingConnector = pendingConnector;
    this.#status = status;
    this.#errors = errors;
    this.#reason = reason;
    this.#rejectionReason = rejectionReason;
  }

  static accepted(
    acceptedData: Record<string, unknown>,
    appliedStep: string,
    nextState: WorkflowNextState,
    takenTransition?: NormalizedWorkflowTransition,
    customerDataDeliveries: readonly CustomerDataDelivery[] = [],
    documentExpiry: DocumentExpiry | null = null,
  ): WorkflowEvaluationResult {
    return new WorkflowEvaluationResult(
      'accepted',
      acceptedData,
      appliedStep,
      nextState,
      takenTransition,
      undefined,
      undefined,
      undefined,
      undefined,
      customerDataDeliveries,
      documentExpiry,
    );
  }

  static parkedAsyncCallback(
    acceptedData: Record<string, unknown>,
    appliedStep: string,
    nextState: WorkflowNextState,
    pendingConnector: ConnectorPendingExecution,
  ): WorkflowEvaluationResult {
    return new WorkflowEvaluationResult(
      'parked-async-callback',
      acceptedData,
      appliedStep,
      nextState,
      undefined,
      pendingConnector,
    );
  }

  static terminalInvalid(
    reason: WorkflowEvaluationInvalidReason,
    projection: WorkflowTerminalInvalidProjection,
    customerDataDeliveries: readonly CustomerDataDelivery[] = [],
  ): WorkflowEvaluationResult {
    return new WorkflowEvaluationResult(
      'terminal-invalid',
      undefined,
      projection.appliedStep,
      projection.nextState,
      undefined,
      undefined,
      {},
      reason,
      undefined,
      customerDataDeliveries,
    );
  }

  static retryableInvalidData(
    errors: WorkflowEvaluationFieldErrors,
    appliedStep: string,
  ): WorkflowEvaluationResult {
    return new WorkflowEvaluationResult(
      'retryable-invalid-data',
      undefined,
      appliedStep,
      undefined,
      undefined,
      undefined,
      errors,
    );
  }

  static manualTransitionUnavailable(
    projection?: WorkflowInvalidProjection,
  ): WorkflowEvaluationResult {
    return new WorkflowEvaluationResult(
      'manual-transition-unavailable',
      undefined,
      projection?.appliedStep,
      projection?.nextState,
      undefined,
      undefined,
      {},
      'UNKNOWN_STATE',
    );
  }

  static unknownEvaluation(reason: WorkflowEvaluationInvalidReason = 'UNKNOWN_STATE') {
    return new WorkflowEvaluationResult(
      'unknown-evaluation',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {},
      reason,
    );
  }

  static rejected(
    acceptedData: Record<string, unknown>,
    appliedStep: string,
    nextState: WorkflowNextState,
    rejectionReason: WorkflowEvaluationRejectionReason,
    takenTransition?: NormalizedWorkflowTransition,
    customerDataDeliveries: readonly CustomerDataDelivery[] = [],
  ): WorkflowEvaluationResult {
    return new WorkflowEvaluationResult(
      'rejected',
      acceptedData,
      appliedStep,
      nextState,
      takenTransition,
      undefined,
      undefined,
      undefined,
      rejectionReason,
      customerDataDeliveries,
    );
  }

  isAccepted(): boolean {
    return this.#status === 'accepted';
  }

  isParkedAsyncCallback(): boolean {
    return this.#status === 'parked-async-callback';
  }

  isTerminalInvalid(): boolean {
    return this.#status === 'terminal-invalid';
  }

  isRetryableInvalidData(): boolean {
    return this.#status === 'retryable-invalid-data';
  }

  isManualTransitionUnavailable(): boolean {
    return this.#status === 'manual-transition-unavailable';
  }

  isUnknownEvaluation(): boolean {
    return this.#status === 'unknown-evaluation';
  }

  isRejected(): boolean {
    return this.#status === 'rejected';
  }

  getStatus(): WorkflowEvaluationStatus {
    return this.#status;
  }

  getAcceptedData(): Readonly<Record<string, unknown>> | undefined {
    return this.acceptedData;
  }

  getAppliedStep(): string | undefined {
    return this.appliedStep;
  }

  getNextState(): WorkflowNextState | undefined {
    return this.nextState;
  }

  getTakenTransition(): NormalizedWorkflowTransition | undefined {
    return this.#takenTransition;
  }

  getPendingConnector(): ConnectorPendingExecution | undefined {
    return this.#pendingConnector;
  }

  getCustomerDataDeliveries(): readonly CustomerDataDelivery[] {
    return this.#customerDataDeliveries;
  }

  /** The expiry an approved KYC verdict reported, for the engine to record on the customer. */
  getDocumentExpiry(): DocumentExpiry | null {
    return this.#documentExpiry;
  }

  getErrors(): WorkflowEvaluationFieldErrors {
    return this.#errors;
  }

  getReason(): WorkflowEvaluationInvalidReason | undefined {
    return this.#reason;
  }

  getRejectionReason(): WorkflowEvaluationRejectionReason | undefined {
    return this.#rejectionReason;
  }
}
