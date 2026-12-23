import { EntityManager, Repository } from 'typeorm';
import { WebhookEventPayload, WebhookEventType } from './webhook-event';
import { WebhookRepository, WEBHOOK_OUTBOX_RETRY_DEFAULTS } from './webhook.repository';
import { WebhookOutboxEntity, WebhookOutboxStatus } from './entity/webhook-outbox.entity';

describe('WebhookRepository', () => {
  const createPayload = (): WebhookEventPayload => ({
    version: 1,
    event: {
      id: '01912345-6789-7abc-8def-0123456789ab',
      type: WebhookEventType.ONBOARDING_STATE_CHANGED,
      occurredAt: '2026-07-21T10:00:00.000Z',
    },
    onboarding: {
      id: '01912345-6789-7abc-8def-0123456789aa',
      workflowId: 'passport-check',
      workflowVersion: 1,
      status: 'awaiting_user',
      currentStep: 'capture_alias',
      completedAt: null,
    },
  });

  const createHarness = () => {
    const queryBuilderMock = {
      select: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      returning: jest.fn().mockReturnThis(),
      setParameters: jest.fn().mockReturnThis(),
      execute: jest.fn(),
      getRawMany: jest.fn(),
    };
    const repositoryMock = {
      create: jest.fn(),
      save: jest.fn(),
      findOne: jest.fn(),
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilderMock),
    } as unknown as Repository<WebhookOutboxEntity>;
    const manager = {
      getRepository: jest.fn().mockReturnValue(repositoryMock),
    } as unknown as EntityManager;

    return {
      sut: new WebhookRepository(),
      manager,
      repositoryMock,
      queryBuilderMock,
    };
  };

  it('creates a pending outbox intent via caller manager with zero attempts and retry defaults', async () => {
    const harness = createHarness();
    const created = Object.assign(new WebhookOutboxEntity(), {
      id: '01912345-6789-7abc-8def-0123456789ac',
      onboardingId: '01912345-6789-7abc-8def-0123456789aa',
      eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
      status: WebhookOutboxStatus.PENDING,
      attempts: 0,
      maxAttempts: WEBHOOK_OUTBOX_RETRY_DEFAULTS.maxAttempts,
      baseDelayMs: WEBHOOK_OUTBOX_RETRY_DEFAULTS.baseDelayMs,
      backoffMultiplier: WEBHOOK_OUTBOX_RETRY_DEFAULTS.backoffMultiplier,
      maxBackoffMs: WEBHOOK_OUTBOX_RETRY_DEFAULTS.maxBackoffMs,
      nextDeliveryAt: new Date(Date.now()),
      sendingStartedAt: null,
      deliveredAt: null,
    });
    (harness.repositoryMock.create as jest.Mock).mockReturnValue(created);
    (harness.repositoryMock.save as jest.Mock).mockResolvedValue(created);

    const before = Date.now();
    const result = await harness.sut.createPending(harness.manager, {
      onboardingId: '01912345-6789-7abc-8def-0123456789aa',
      organizationId: '01912345-6789-7abc-8def-0123456789cc',
      eventType: WebhookEventType.ONBOARDING_STATE_CHANGED,
      endpointUrl: 'https://client.example/webhooks/onboarding',
      payload: createPayload(),
    });
    const after = Date.now();

    expect(harness.manager.getRepository).toHaveBeenCalledWith(WebhookOutboxEntity);
    expect(harness.repositoryMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: '01912345-6789-7abc-8def-0123456789cc',
        eventId: createPayload().event.id,
        id: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
        ),
        status: WebhookOutboxStatus.PENDING,
        attempts: 0,
        maxAttempts: WEBHOOK_OUTBOX_RETRY_DEFAULTS.maxAttempts,
        baseDelayMs: WEBHOOK_OUTBOX_RETRY_DEFAULTS.baseDelayMs,
        backoffMultiplier: WEBHOOK_OUTBOX_RETRY_DEFAULTS.backoffMultiplier,
        maxBackoffMs: WEBHOOK_OUTBOX_RETRY_DEFAULTS.maxBackoffMs,
        nextDeliveryAt: expect.any(Date),
        sendingStartedAt: null,
        deliveredAt: null,
      }),
    );
    expect(
      (harness.repositoryMock.create as jest.Mock).mock.calls[0][0].nextDeliveryAt.getTime(),
    ).toBeGreaterThanOrEqual(before);
    expect(
      (harness.repositoryMock.create as jest.Mock).mock.calls[0][0].nextDeliveryAt.getTime(),
    ).toBeLessThanOrEqual(after);
    expect(harness.repositoryMock.save).toHaveBeenCalledWith(created);
    expect(result).toBe(created);
  });

  it('creates an unsent outbox row: ERROR, no endpoint, no attempt, nothing scheduled', async () => {
    const harness = createHarness();
    const payload: WebhookEventPayload = {
      version: 1,
      event: {
        id: '01912345-6789-7abc-8def-0123456789b1',
        type: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
        occurredAt: '2026-07-22T10:00:00.000Z',
      },
      business: { id: '01912345-6789-7abc-8def-0123456789b2' },
    };
    const created = Object.assign(new WebhookOutboxEntity(), { id: 'unsent-1' });
    (harness.repositoryMock.create as jest.Mock).mockReturnValue(created);
    (harness.repositoryMock.save as jest.Mock).mockResolvedValue(created);

    const result = await harness.sut.createUnsent(harness.manager, {
      onboardingId: null,
      organizationId: '01912345-6789-7abc-8def-0123456789cc',
      eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
      payload,
    });

    expect(harness.manager.getRepository).toHaveBeenCalledWith(WebhookOutboxEntity);
    expect(harness.repositoryMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        onboardingId: null,
        organizationId: '01912345-6789-7abc-8def-0123456789cc',
        eventId: payload.event.id,
        eventType: WebhookEventType.BUSINESS_STAKEHOLDERS_UPDATED,
        endpointUrl: null,
        payload,
        status: WebhookOutboxStatus.ERROR,
        attempts: 0,
        nextDeliveryAt: null,
        sendingStartedAt: null,
        lastAttemptedAt: null,
        deliveredAt: null,
      }),
    );
    expect(harness.repositoryMock.save).toHaveBeenCalledWith(created);
    expect(result).toBe(created);
  });

  it('reads by id via caller manager', async () => {
    const harness = createHarness();
    const existing = Object.assign(new WebhookOutboxEntity(), {
      id: '01912345-6789-7abc-8def-0123456789ac',
    });
    (harness.repositoryMock.findOne as jest.Mock).mockResolvedValue(existing);

    const result = await harness.sut.findById(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
    );

    expect(harness.manager.getRepository).toHaveBeenCalledWith(WebhookOutboxEntity);
    expect(harness.repositoryMock.findOne).toHaveBeenCalledWith({
      where: { id: '01912345-6789-7abc-8def-0123456789ac' },
    });
    expect(result).toBe(existing);
  });

  it('claims a pending row and returns the persisted snapshot', async () => {
    const harness = createHarness();
    const claimedRaw = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      onboarding_id: '01912345-6789-7abc-8def-0123456789aa',
      event_type: WebhookEventType.ONBOARDING_STATE_CHANGED,
      endpoint_url: 'https://client.example/webhooks/onboarding',
      status: WebhookOutboxStatus.SENDING,
      attempts: 2,
      max_attempts: 5,
      base_delay_ms: 5000,
      backoff_multiplier: 2,
      max_backoff_ms: 300000,
      next_delivery_at: null,
      sending_started_at: new Date('2026-07-21T10:01:00.000Z'),
      created_at: new Date('2026-07-21T10:00:00.000Z'),
      updated_at: new Date('2026-07-21T10:01:00.000Z'),
      delivered_at: null,
      payload: createPayload(),
    };
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({ raw: [claimedRaw] });

    const result = await harness.sut.claimPendingForDelivery(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
    );

    expect(harness.manager.getRepository).toHaveBeenCalledWith(WebhookOutboxEntity);
    expect(harness.queryBuilderMock.update).toHaveBeenCalledWith(WebhookOutboxEntity);
    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith({
      status: WebhookOutboxStatus.SENDING,
      attempts: expect.any(Function),
      sendingStartedAt: expect.any(Function),
      lastAttemptedAt: expect.any(Function),
      nextDeliveryAt: null,
    });
    expect(harness.queryBuilderMock.where).toHaveBeenCalledWith('id = :id', {
      id: '01912345-6789-7abc-8def-0123456789ac',
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenNthCalledWith(1, 'status = :status', {
      status: WebhookOutboxStatus.PENDING,
    });
    expect(harness.queryBuilderMock.returning).toHaveBeenCalledWith('*');
    expect(result).toEqual(
      expect.objectContaining({
        id: claimedRaw.id,
        onboardingId: claimedRaw.onboarding_id,
        eventType: claimedRaw.event_type,
        endpointUrl: claimedRaw.endpoint_url,
        status: claimedRaw.status,
        attempts: claimedRaw.attempts,
        payload: claimedRaw.payload,
        createdAt: claimedRaw.created_at,
        updatedAt: claimedRaw.updated_at,
        deliveredAt: claimedRaw.delivered_at,
      }),
    );
  });

  it('finds a bounded set of due pending ids ordered by due time', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.getRawMany as jest.Mock).mockResolvedValue([
      { id: 'one' },
      { id: 'two' },
    ]);

    const result = await harness.sut.findDuePendingIds(harness.manager, 25);

    expect(harness.queryBuilderMock.select).toHaveBeenCalledWith('outbox.id', 'id');
    expect(harness.queryBuilderMock.where).toHaveBeenCalledWith('outbox.status = :status', {
      status: WebhookOutboxStatus.PENDING,
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith(
      'outbox.next_delivery_at <= CURRENT_TIMESTAMP',
      {},
    );
    expect(harness.queryBuilderMock.orderBy).toHaveBeenCalledWith('outbox.next_delivery_at', 'ASC');
    expect(harness.queryBuilderMock.addOrderBy).toHaveBeenCalledWith('outbox.id', 'ASC');
    expect(harness.queryBuilderMock.limit).toHaveBeenCalledWith(25);
    expect(result).toEqual(['one', 'two']);
  });

  it('claims due pending rows with a database-clock due guard', async () => {
    const harness = createHarness();
    const claimedRaw = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      status: WebhookOutboxStatus.SENDING,
      attempts: 1,
      max_attempts: 5,
      base_delay_ms: 5000,
      backoff_multiplier: 2,
      max_backoff_ms: 300000,
      next_delivery_at: null,
      sending_started_at: new Date('2026-07-21T10:01:00.000Z'),
    };
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({ raw: [claimedRaw] });

    await harness.sut.claimPendingForDelivery(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
      { dueCheck: true },
    );

    expect(harness.queryBuilderMock.where).toHaveBeenCalledWith('id = :id', {
      id: '01912345-6789-7abc-8def-0123456789ac',
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('status = :status', {
      status: WebhookOutboxStatus.PENDING,
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith(
      'next_delivery_at <= CURRENT_TIMESTAMP',
      {},
    );
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('attempts < max_attempts', {});
  });

  it('returns null when a competing claim already moved the row to sending', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({ raw: [] });

    const result = await harness.sut.claimPendingForDelivery(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
    );

    expect(result).toBeNull();
  });

  it.each([
    { attempts: 1, expectedDelayMs: 5000 },
    { attempts: 2, expectedDelayMs: 10000 },
    { attempts: 3, expectedDelayMs: 20000 },
    { attempts: 4, expectedDelayMs: 40000 },
  ])(
    'schedules an exact retry delay of $expectedDelayMs ms for a failed attempt $attempts',
    async ({ attempts, expectedDelayMs }) => {
      const harness = createHarness();
      const baseTime = new Date('2026-07-21T10:00:00.000Z').getTime();
      const claimedRaw = {
        id: '01912345-6789-7abc-8def-0123456789ac',
        status: WebhookOutboxStatus.PENDING,
        attempts,
        max_attempts: 5,
        base_delay_ms: 5000,
        backoff_multiplier: 2,
        max_backoff_ms: 300000,
        next_delivery_at: new Date('2026-07-21T10:00:05.000Z'),
        sending_started_at: null,
        delivered_at: null,
      };
      (harness.repositoryMock.findOne as jest.Mock).mockResolvedValue(claimedRaw);
      (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({ raw: [claimedRaw] });

      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseTime);

      try {
        const result = await harness.sut.finalizeFailedClaimFromSending(
          harness.manager,
          '01912345-6789-7abc-8def-0123456789ac',
        );

        expect(harness.queryBuilderMock.set).toHaveBeenCalledWith(
          expect.objectContaining({
            status: WebhookOutboxStatus.PENDING,
            sendingStartedAt: null,
            deliveredAt: null,
          }),
        );
        expect(
          (harness.queryBuilderMock.set as jest.Mock).mock.calls[0][0].nextDeliveryAt.getTime(),
        ).toBe(baseTime + expectedDelayMs);
        expect(result).toEqual(
          expect.objectContaining({ id: claimedRaw.id, status: claimedRaw.status }),
        );
      } finally {
        nowSpy.mockRestore();
      }
    },
  );

  it('moves a final failed attempt to error instead of rescheduling', async () => {
    const harness = createHarness();
    const claimedRaw = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      status: WebhookOutboxStatus.ERROR,
      attempts: 5,
      max_attempts: 5,
      base_delay_ms: 5000,
      backoff_multiplier: 2,
      max_backoff_ms: 300000,
      next_delivery_at: null,
      sending_started_at: null,
      delivered_at: null,
    };
    (harness.repositoryMock.findOne as jest.Mock).mockResolvedValue(claimedRaw);
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({ raw: [claimedRaw] });

    const result = await harness.sut.finalizeFailedClaimFromSending(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
    );

    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith(
      expect.objectContaining({
        status: WebhookOutboxStatus.ERROR,
        nextDeliveryAt: null,
        sendingStartedAt: null,
        deliveredAt: null,
      }),
    );
    expect(result).toEqual(
      expect.objectContaining({ id: claimedRaw.id, status: claimedRaw.status }),
    );
  });

  it('releases a claim that could not be signed back to pending without spending its attempt', async () => {
    const harness = createHarness();
    const releasedRaw = {
      id: '01912345-6789-7abc-8def-0123456789ac',
      status: WebhookOutboxStatus.PENDING,
      attempts: 4,
      max_attempts: 5,
      base_delay_ms: 5000,
      backoff_multiplier: 2,
      max_backoff_ms: 300000,
      next_delivery_at: new Date('2026-07-21T10:05:00.000Z'),
      sending_started_at: null,
      delivered_at: null,
    };
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({ raw: [releasedRaw] });

    const result = await harness.sut.releaseClaimAfterSigningFailure(
      harness.manager,
      releasedRaw.id,
    );

    const set = (harness.queryBuilderMock.set as jest.Mock).mock.calls[0][0];
    expect(set).toEqual(
      expect.objectContaining({
        status: WebhookOutboxStatus.PENDING,
        sendingStartedAt: null,
        deliveredAt: null,
      }),
    );
    expect(set.attempts()).toBe('attempts - 1');
    expect(set.nextDeliveryAt()).toBe(
      "CURRENT_TIMESTAMP + max_backoff_ms * INTERVAL '1 millisecond'",
    );
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('status = :status', {
      status: WebhookOutboxStatus.SENDING,
    });
    expect(harness.repositoryMock.findOne).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({ id: releasedRaw.id, status: WebhookOutboxStatus.PENDING }),
    );
  });

  it('expires stale sending leases, turns them into error, and returns the affected ids', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.getRawMany as jest.Mock).mockResolvedValue([
      { id: 'outbox-1' },
      { id: 'outbox-2' },
    ]);
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({
      raw: [{ id: 'outbox-1' }, { id: 'outbox-2' }],
    });

    const expiredIds = await harness.sut.expireStaleSendingLeases(harness.manager, 60_000, 25);

    expect(harness.queryBuilderMock.where).toHaveBeenCalledWith('id IN (:...ids)', {
      ids: ['outbox-1', 'outbox-2'],
    });
    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith({
      status: WebhookOutboxStatus.ERROR,
      sendingStartedAt: null,
      nextDeliveryAt: null,
      deliveredAt: null,
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith(
      'sending_started_at IS NOT NULL',
      {},
    );
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith(
      "sending_started_at < CURRENT_TIMESTAMP - INTERVAL '60000 milliseconds'",
      {},
    );
    expect(expiredIds).toEqual(['outbox-1', 'outbox-2']);
  });

  it('returns no ids when no leases are expired', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.getRawMany as jest.Mock).mockResolvedValue([]);

    const expiredIds = await harness.sut.expireStaleSendingLeases(harness.manager, 60_000, 25);

    expect(expiredIds).toEqual([]);
    expect(harness.queryBuilderMock.execute).not.toHaveBeenCalled();
  });

  it('derives the SELECT and UPDATE staleness predicates from the same source, aliased and unaliased', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.getRawMany as jest.Mock).mockResolvedValue([{ id: 'outbox-1' }]);
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValue({
      raw: [{ id: 'outbox-1' }],
    });

    await harness.sut.expireStaleSendingLeases(harness.manager, 60_000, 25);

    const selectPredicates = (harness.queryBuilderMock.andWhere as jest.Mock).mock.calls
      .map(([predicate]) => predicate)
      .filter((predicate: string) => predicate.startsWith('outbox.sending_started_at'));
    const updatePredicates = (harness.queryBuilderMock.andWhere as jest.Mock).mock.calls
      .map(([predicate]) => predicate)
      .filter(
        (predicate: string) =>
          predicate.startsWith('sending_started_at') &&
          !predicate.startsWith('sending_started_at_'),
      );

    expect(selectPredicates).toEqual([
      'outbox.sending_started_at IS NOT NULL',
      "outbox.sending_started_at < CURRENT_TIMESTAMP - INTERVAL '60000 milliseconds'",
    ]);
    expect(updatePredicates).toEqual([
      'sending_started_at IS NOT NULL',
      "sending_started_at < CURRENT_TIMESTAMP - INTERVAL '60000 milliseconds'",
    ]);
    // Same lease duration, same column name: the aliased and unaliased predicates differ only
    // by the `outbox.` prefix, which is exactly what a single shared helper guarantees.
    selectPredicates.forEach((predicate: string, index: number) => {
      expect(predicate).toBe(`outbox.${updatePredicates[index]}`);
    });
  });

  it('bounds the stale-lease selection to the configured batch size, oldest leases first', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.getRawMany as jest.Mock).mockResolvedValue([]);

    await harness.sut.expireStaleSendingLeases(harness.manager, 60_000, 25);

    expect(harness.queryBuilderMock.select).toHaveBeenCalledWith('outbox.id', 'id');
    expect(harness.queryBuilderMock.where).toHaveBeenCalledWith('outbox.status = :status', {
      status: WebhookOutboxStatus.SENDING,
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith(
      'outbox.sending_started_at IS NOT NULL',
      {},
    );
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith(
      "outbox.sending_started_at < CURRENT_TIMESTAMP - INTERVAL '60000 milliseconds'",
      {},
    );
    expect(harness.queryBuilderMock.orderBy).toHaveBeenCalledWith(
      'outbox.sending_started_at',
      'ASC',
    );
    expect(harness.queryBuilderMock.addOrderBy).toHaveBeenCalledWith('outbox.id', 'ASC');
    expect(harness.queryBuilderMock.limit).toHaveBeenCalledWith(25);
  });

  it('marks delivered from sending and returns false when no row matched', async () => {
    const harness = createHarness();
    const deliveredAt = new Date('2026-07-21T12:00:00.000Z');
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({ affected: 1 });

    const wasUpdated = await harness.sut.markDeliveredFromSending(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
      deliveredAt,
    );

    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith({
      status: WebhookOutboxStatus.DELIVERED,
      deliveredAt,
      sendingStartedAt: null,
      nextDeliveryAt: null,
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('status = :status', {
      status: WebhookOutboxStatus.SENDING,
    });
    expect(wasUpdated).toBe(true);

    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({ affected: 0 });
    const wasNotUpdated = await harness.sut.markDeliveredFromSending(
      harness.manager,
      '01912345-6789-7abc-8def-0123456789ac',
      deliveredAt,
    );

    expect(wasNotUpdated).toBe(false);
  });

  it('claims only ERROR rows for a resend and stamps the attempt', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({
      raw: [{ id: 'outbox-1', status: WebhookOutboxStatus.SENDING, attempts: 6 }],
    });

    const claimed = await harness.sut.claimUndeliveredForResend(harness.manager, 'outbox-1');

    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith({
      status: WebhookOutboxStatus.SENDING,
      attempts: expect.any(Function),
      sendingStartedAt: expect.any(Function),
      lastAttemptedAt: expect.any(Function),
      nextDeliveryAt: null,
    });
    expect(harness.queryBuilderMock.where).toHaveBeenCalledWith('id = :id', { id: 'outbox-1' });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('status = :status', {
      status: WebhookOutboxStatus.ERROR,
    });
    expect(claimed).toEqual(expect.objectContaining({ id: 'outbox-1', attempts: 6 }));
    expect(harness.queryBuilderMock.set.mock.calls[0][0]).not.toHaveProperty('endpointUrl');

    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({ raw: [] });

    expect(await harness.sut.claimUndeliveredForResend(harness.manager, 'outbox-1')).toBeNull();
  });

  it('gives an unsent row the address with the claim and keeps one it already has', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({
      raw: [{ id: 'outbox-1', status: WebhookOutboxStatus.SENDING, attempts: 1 }],
    });

    await harness.sut.claimUndeliveredForResend(
      harness.manager,
      'outbox-1',
      'https://client.example/notifications',
    );

    const [setValues] = harness.queryBuilderMock.set.mock.calls[0];
    expect(setValues.endpointUrl()).toBe('COALESCE(endpoint_url, :endpointUrl)');
    expect(harness.queryBuilderMock.setParameters).toHaveBeenCalledWith({
      endpointUrl: 'https://client.example/notifications',
    });
  });

  it('returns a failed resend to ERROR with no retry scheduled, whatever the attempts left', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({
      raw: [{ id: 'outbox-1', status: WebhookOutboxStatus.ERROR, attempts: 2, max_attempts: 5 }],
    });

    const failed = await harness.sut.markResendFailed(harness.manager, 'outbox-1');

    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith({
      status: WebhookOutboxStatus.ERROR,
      sendingStartedAt: null,
      nextDeliveryAt: null,
    });
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('status = :status', {
      status: WebhookOutboxStatus.SENDING,
    });
    expect(failed).toEqual(expect.objectContaining({ status: WebhookOutboxStatus.ERROR }));
  });

  it('returns a resend whose signing failed to ERROR, gives its attempt back and schedules no retry', async () => {
    const harness = createHarness();
    (harness.queryBuilderMock.execute as jest.Mock).mockResolvedValueOnce({
      raw: [{ id: 'outbox-1', status: WebhookOutboxStatus.ERROR, attempts: 5 }],
    });

    const released = await harness.sut.releaseResendClaimAfterSigningFailure(
      harness.manager,
      'outbox-1',
    );

    expect(harness.queryBuilderMock.set).toHaveBeenCalledWith({
      status: WebhookOutboxStatus.ERROR,
      attempts: expect.any(Function),
      sendingStartedAt: null,
      nextDeliveryAt: null,
    });
    const { attempts } = (harness.queryBuilderMock.set as jest.Mock).mock.calls[0][0] as {
      attempts: () => string;
    };
    expect(attempts()).toBe('attempts - 1');
    expect(harness.queryBuilderMock.andWhere).toHaveBeenCalledWith('status = :status', {
      status: WebhookOutboxStatus.SENDING,
    });
    expect(released).toEqual(expect.objectContaining({ status: WebhookOutboxStatus.ERROR }));
  });

  it('finds an undelivered row by event id, scoped to an organization when given one', async () => {
    const harness = createHarness();
    const row = Object.assign(new WebhookOutboxEntity(), { id: 'outbox-1' });
    (harness.repositoryMock.findOne as jest.Mock).mockResolvedValueOnce(row);

    expect(await harness.sut.findUndeliveredByEventId(harness.manager, 'org-1', 'event-1')).toBe(
      row,
    );
    expect(harness.repositoryMock.findOne).toHaveBeenCalledWith({
      where: { eventId: 'event-1', status: WebhookOutboxStatus.ERROR, organizationId: 'org-1' },
    });

    (harness.repositoryMock.findOne as jest.Mock).mockResolvedValueOnce(null);

    expect(
      await harness.sut.findUndeliveredByEventId(harness.manager, null, 'event-1'),
    ).toBeUndefined();
    expect(harness.repositoryMock.findOne).toHaveBeenLastCalledWith({
      where: { eventId: 'event-1', status: WebhookOutboxStatus.ERROR },
    });
  });

  it('pages ERROR rows newest attempt first, narrowed to an organization when given one', async () => {
    const harness = createHarness();
    const rows = [Object.assign(new WebhookOutboxEntity(), { id: 'outbox-1' })];
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      clone: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(21),
      getMany: jest.fn().mockResolvedValue(rows),
    };
    (harness.repositoryMock.createQueryBuilder as jest.Mock).mockReturnValue(queryBuilder);

    const page = await harness.sut.findUndeliveredPage(harness.manager, 'org-1', {
      page: 2,
      limit: 10,
    });

    expect(queryBuilder.where).toHaveBeenCalledWith('outbox.status = :status', {
      status: WebhookOutboxStatus.ERROR,
    });
    expect(queryBuilder.andWhere).toHaveBeenCalledWith('outbox.organizationId = :organizationId', {
      organizationId: 'org-1',
    });
    expect(queryBuilder.orderBy).toHaveBeenCalledWith(
      'outbox.lastAttemptedAt',
      'DESC',
      'NULLS LAST',
    );
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('outbox.id', 'ASC');
    expect(queryBuilder.skip).toHaveBeenCalledWith(10);
    expect(page).toEqual({ items: rows, total: 21, page: 2, limit: 10, totalPages: 3 });

    queryBuilder.andWhere.mockClear();
    await harness.sut.findUndeliveredPage(harness.manager, null, { page: 1, limit: 10 });

    expect(queryBuilder.andWhere).not.toHaveBeenCalled();
  });

  it('pages ERROR rows oldest attempt first, unsent ones leading, when asked for', async () => {
    const harness = createHarness();
    const queryBuilder = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      clone: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(0),
      getMany: jest.fn().mockResolvedValue([]),
    };
    (harness.repositoryMock.createQueryBuilder as jest.Mock).mockReturnValue(queryBuilder);

    await harness.sut.findUndeliveredPage(
      harness.manager,
      'org-1',
      { page: 1, limit: 10 },
      { oldestAttemptFirst: true },
    );

    expect(queryBuilder.orderBy).toHaveBeenCalledWith(
      'outbox.lastAttemptedAt',
      'ASC',
      'NULLS FIRST',
    );
    expect(queryBuilder.addOrderBy).toHaveBeenCalledWith('outbox.id', 'ASC');
  });
});
