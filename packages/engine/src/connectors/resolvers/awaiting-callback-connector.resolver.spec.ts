import { Logger } from '@nestjs/common';
import { AwaitingCallbackConnectorResolver } from './awaiting-callback-connector.resolver';

type FakeConnector = { id: string; order: number; fallbacks: readonly FakeConnector[] };

/** A step connector as the resolver sees it: an id, an order, and the chain behind it. */
const fakeConnector = (
  id: string,
  order: number,
  fallbacks: readonly FakeConnector[] = [],
): FakeConnector => ({ id, order, fallbacks });

const buildOnboarding = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'onboarding-1',
  workflowVersionId: 'workflow-version-1',
  currentStep: 'collect_identity',
  isApproved: () => false,
  isCompleted: () => false,
  pendingConnector: null,
  ...overrides,
});

const buildWorkflow = (
  connectors: readonly FakeConnector[],
  stepName: string | undefined = 'collect_identity',
) => ({
  findStep: jest.fn((name: string) => (name === stepName ? { connectors } : undefined)),
});

const buildResolver = (
  onboarding: unknown,
  workflow: unknown,
): {
  resolver: AwaitingCallbackConnectorResolver;
  onboardingsRepository: { findOne: jest.Mock };
} => {
  const onboardingsRepository = { findOne: jest.fn().mockResolvedValue(onboarding) };
  const workflowRegistryService = { getByVersionId: jest.fn().mockResolvedValue(workflow) };
  const resolver = new AwaitingCallbackConnectorResolver(
    onboardingsRepository as never,
    workflowRegistryService as never,
  );

  return { resolver, onboardingsRepository };
};

describe('AwaitingCallbackConnectorResolver', () => {
  it('returns undefined for an unknown onboarding', async () => {
    const { resolver } = buildResolver(undefined, buildWorkflow([]));

    await expect(
      resolver.findConnector({ onboardingId: 'missing', connectorId: 'sumsub_kyc' }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined for an approved onboarding', async () => {
    const onboarding = buildOnboarding({ isApproved: () => true });
    const { resolver } = buildResolver(onboarding, buildWorkflow([]));

    await expect(
      resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'sumsub_kyc' }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined for a completed onboarding', async () => {
    const onboarding = buildOnboarding({ isCompleted: () => true });
    const { resolver } = buildResolver(onboarding, buildWorkflow([]));

    await expect(
      resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'sumsub_kyc' }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined when the onboarding has no current step', async () => {
    const onboarding = buildOnboarding({ currentStep: null });
    const { resolver } = buildResolver(onboarding, buildWorkflow([]));

    await expect(
      resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'sumsub_kyc' }),
    ).resolves.toBeUndefined();
  });

  it('returns undefined and warns when the step declares the connector but the onboarding is not parked', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const onboarding = buildOnboarding();
    const workflow = buildWorkflow([fakeConnector('sumsub_kyc', 1)]);
    const { resolver } = buildResolver(onboarding, workflow);

    await expect(
      resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'sumsub_kyc' }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      'AWAITING_CALLBACK_PARK_NOT_RECORDED onboardingId=onboarding-1 connectorId=sumsub_kyc ' +
        'step=collect_identity',
    );

    warn.mockRestore();
  });

  it('never matches the step chain on its own: a fallback id without a park resolves to nothing', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const onboarding = buildOnboarding();
    const primaryDeclaration = fakeConnector('sendgrid_email', 1, [fakeConnector('smtp', 1)]);
    const { resolver } = buildResolver(onboarding, buildWorkflow([primaryDeclaration]));

    await expect(
      resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'smtp' }),
    ).resolves.toBeUndefined();

    jest.restoreAllMocks();
  });

  describe('with a persisted pending connector', () => {
    const pending = (connectorId: string, connectorOrder: number, providerReference?: string) => ({
      connectorName: 'Parked',
      connectorId,
      connectorOrder,
      ...(providerReference === undefined ? {} : { providerReference }),
    });

    it('prefers the persisted record and returns it with the declaration it names', async () => {
      const record = pending('kyc_a', 1, 'session-1');
      const onboarding = buildOnboarding({ pendingConnector: record });
      const declaration = fakeConnector('kyc_a', 1);
      const { resolver } = buildResolver(
        onboarding,
        buildWorkflow([fakeConnector('first', 0), declaration]),
      );

      await expect(
        resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'kyc_a' }),
      ).resolves.toEqual({
        connectorOrder: 1,
        onboarding,
        connector: declaration,
        pendingConnector: record,
      });
    });

    it('returns undefined when the callback names another connector than the parked one', async () => {
      const onboarding = buildOnboarding({ pendingConnector: pending('kyc_a', 1) });
      const { resolver } = buildResolver(onboarding, buildWorkflow([fakeConnector('kyc_b', 1)]));

      await expect(
        resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'kyc_b' }),
      ).resolves.toBeUndefined();
    });

    it('returns undefined when the step has no slot at the parked order', async () => {
      const onboarding = buildOnboarding({ pendingConnector: pending('kyc_a', 3) });
      const { resolver } = buildResolver(onboarding, buildWorkflow([fakeConnector('kyc_a', 1)]));

      await expect(
        resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'kyc_a' }),
      ).resolves.toBeUndefined();
    });

    it('finds the parked link inside the slot chain', async () => {
      const record = pending('smtp', 1);
      const onboarding = buildOnboarding({ pendingConnector: record });
      const fallback = fakeConnector('smtp', 1);
      const { resolver } = buildResolver(
        onboarding,
        buildWorkflow([fakeConnector('sendgrid_email', 1, [fallback])]),
      );

      await expect(
        resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'smtp' }),
      ).resolves.toEqual({
        connectorOrder: 1,
        onboarding,
        connector: fallback,
        pendingConnector: record,
      });
    });

    it('substitutes the parked id into the primary when the slot was switched while parked', async () => {
      const record = pending('kyc_a', 1, 'session-1');
      const onboarding = buildOnboarding({ pendingConnector: record });
      const switchedPrimary = { ...fakeConnector('kyc_b', 1), config: { sourceKey: 'source' } };
      const { resolver } = buildResolver(onboarding, buildWorkflow([switchedPrimary]));

      await expect(
        resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'kyc_a' }),
      ).resolves.toEqual({
        connectorOrder: 1,
        onboarding,
        connector: { ...switchedPrimary, id: 'kyc_a' },
        pendingConnector: record,
      });
    });

    it('rejects the switched-to provider while the park still names the previous one', async () => {
      const onboarding = buildOnboarding({ pendingConnector: pending('kyc_a', 1) });
      const { resolver } = buildResolver(onboarding, buildWorkflow([fakeConnector('kyc_b', 1)]));

      await expect(
        resolver.findConnector({ onboardingId: 'onboarding-1', connectorId: 'kyc_b' }),
      ).resolves.toBeUndefined();
    });
  });

  describe('with a query-built lookup', () => {
    const parked = (overrides: Partial<Record<string, unknown>> = {}) =>
      buildOnboarding({
        pendingConnector: {
          connectorName: 'Parked',
          connectorId: 'kyc_a',
          connectorOrder: 1,
          providerReference: 'applicant-1',
        },
        ...overrides,
      });

    /** A chainable query builder whose terminal calls resolve to the given rows. */
    const buildQueryResolver = (
      rows: readonly unknown[],
      workflow: unknown = buildWorkflow([]),
    ) => {
      const builder: Record<string, jest.Mock> = {};

      for (const method of ['select', 'where', 'andWhere', 'orWhere', 'limit']) {
        builder[method] = jest.fn().mockReturnValue(builder);
      }

      builder.getMany = jest.fn().mockResolvedValue(rows);
      builder.getRawOne = jest.fn().mockResolvedValue(rows[0]);

      const onboardingsRepository = { createQueryBuilder: jest.fn().mockReturnValue(builder) };
      const resolver = new AwaitingCallbackConnectorResolver(
        onboardingsRepository as never,
        { getByVersionId: jest.fn().mockResolvedValue(workflow) } as never,
      );

      return { resolver, builder };
    };

    describe('findConnectorByReference', () => {
      const input = { connectorId: 'kyc_a', providerReference: 'applicant-1' };

      it('resolves the one onboarding parked under the reference', async () => {
        const onboarding = parked();
        const declaration = fakeConnector('kyc_a', 1);
        const { resolver, builder } = buildQueryResolver(
          [onboarding],
          buildWorkflow([declaration]),
        );

        await expect(resolver.findConnectorByReference(input)).resolves.toEqual({
          connectorOrder: 1,
          onboarding,
          connector: declaration,
          pendingConnector: onboarding.pendingConnector,
        });
        expect(builder.andWhere).toHaveBeenCalledWith(
          "(onboarding.pending_connector->>'connectorId') = :connectorId",
          { connectorId: 'kyc_a' },
        );
        expect(builder.andWhere).toHaveBeenCalledWith(
          "(onboarding.pending_connector->>'providerReference') = :providerReference",
          { providerReference: 'applicant-1' },
        );
      });

      it('filters out finished onboardings in the query', async () => {
        const { resolver, builder } = buildQueryResolver([]);

        await expect(resolver.findConnectorByReference(input)).resolves.toBeUndefined();
        expect(builder.where).toHaveBeenCalledWith(
          "onboarding.status <> 'approved' AND onboarding.completed_at IS NULL",
        );
      });

      it('logs the ids and resolves to nothing when several onboardings match', async () => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
        const { resolver } = buildQueryResolver(
          [parked({ id: 'onboarding-1' }), parked({ id: 'onboarding-2' })],
          buildWorkflow([fakeConnector('kyc_a', 1)]),
        );

        await expect(resolver.findConnectorByReference(input)).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledWith(
          'KYC_CALLBACK_REFERENCE_AMBIGUOUS connectorId=kyc_a onboardingIds=onboarding-1,onboarding-2',
        );

        warn.mockRestore();
      });

      it('resolves to nothing when the step no longer exists', async () => {
        const { resolver } = buildQueryResolver([parked()], buildWorkflow([], 'other_step'));

        await expect(resolver.findConnectorByReference(input)).resolves.toBeUndefined();
      });
    });

    describe('hasOpenVerification', () => {
      const input = { customerId: 'customer-1', connectorId: 'kyc_a', excludeOnboardingId: 'o-1' };
      const other = (overrides: Partial<Record<string, unknown>> = {}) =>
        buildOnboarding({ id: 'o-2', context: {}, ...overrides });
      const park = (connectorId: string) => ({ connectorName: 'Parked', connectorId });

      it('is true when another onboarding is parked on the same connector', async () => {
        const { resolver } = buildQueryResolver([other({ pendingConnector: park('kyc_a') })]);

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(true);
      });

      it('is false when the other onboarding is parked on another connector', async () => {
        const { resolver } = buildQueryResolver([other({ pendingConnector: park('kyc_b') })]);

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(false);
      });

      /** A compiled workflow as `describeDefinition` reports it: steps, transitions, connector types. */
      const describedWorkflow = () => ({
        describeDefinition: () => ({
          steps: [
            {
              name: 'submit_kyc',
              transitions: [
                { status: 'success', target: 'manual_review' },
                { status: 'rejected', target: null },
              ],
              connectors: [{ type: 'kyc', fallbacks: [] }],
            },
            {
              name: 'manual_review',
              transitions: [{ status: 'success', target: 'provision_account' }],
              connectors: [],
            },
            {
              name: 'provision_account',
              transitions: [{ status: 'success', target: 'await_account' }],
              connectors: [{ type: 'custom', fallbacks: [] }],
            },
            { name: 'await_account', transitions: [], connectors: [] },
          ],
        }),
      });
      const retry = { kycOutcome: 'retry' };

      it('is true for a retry verdict on a step that can still reach a KYC step', async () => {
        const { resolver } = buildQueryResolver(
          [other({ currentStep: 'submit_kyc', context: retry })],
          describedWorkflow(),
        );

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(true);
      });

      it('is false for a retry verdict on a step past every KYC step', async () => {
        const { resolver } = buildQueryResolver(
          [other({ currentStep: 'provision_account', context: retry })],
          describedWorkflow(),
        );

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(false);
      });

      it('is true for a retry verdict when its workflow version is not found', async () => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        const { resolver } = buildQueryResolver([other({ context: retry })], {
          describeDefinition: () => {
            throw new Error('not found');
          },
        });

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(true);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('KYC_RETRY_WORKFLOW_NOT_FOUND'));

        warn.mockRestore();
      });

      it('is true for a retry verdict when its step is not in the workflow', async () => {
        const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
        const { resolver } = buildQueryResolver(
          [other({ currentStep: 'gone', context: retry })],
          describedWorkflow(),
        );

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(true);

        warn.mockRestore();
      });

      it('is false for another outcome with no park', async () => {
        const { resolver } = buildQueryResolver([other({ context: { kycOutcome: 'verified' } })]);

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(false);
      });

      it('is false when there are no other onboardings', async () => {
        const { resolver } = buildQueryResolver([]);

        await expect(resolver.hasOpenVerification(input)).resolves.toBe(false);
      });

      it('excludes the onboarding itself and finished ones in the query', async () => {
        const { resolver, builder } = buildQueryResolver([]);

        await resolver.hasOpenVerification(input);

        expect(builder.where).toHaveBeenCalledWith('onboarding.customer_id = :customerId', {
          customerId: 'customer-1',
        });
        expect(builder.andWhere).toHaveBeenCalledWith('onboarding.id <> :excludeOnboardingId', {
          excludeOnboardingId: 'o-1',
        });
        expect(builder.andWhere).toHaveBeenCalledWith(
          "onboarding.status <> 'approved' AND onboarding.completed_at IS NULL",
        );
      });
    });
  });
});
