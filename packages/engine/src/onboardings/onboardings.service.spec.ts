import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { isAuditRecorded } from '../audit/audit-recorded.marker';
import { WorkflowEvaluationResult, type WorkflowNextState } from '../workflows/domain/workflow';
import { WorkflowNotFoundException } from '../workflows/errors/workflow-not-found.exception';
import { ConnectorExecutionResult } from '../connectors/ports/connector-execution-result';
import { ConnectorPayloadFieldNotFoundError } from '../connectors/errors/connector-payload-field-not-found.error';
import { BusinessExternalIdTakenError } from '../businesses/errors/business-external-id-taken.error';
import { CustomerExternalIdTakenError } from '../customers/errors/customer-external-id-taken.error';
import { CustomerExternalIdNotAcceptedException } from './errors/customer-external-id-not-accepted.exception';
import { CustomerExternalIdTakenException } from './errors/customer-external-id-taken.exception';
import { BusinessExternalIdNotAcceptedException } from './errors/business-external-id-not-accepted.exception';
import { BusinessExternalIdTakenException } from './errors/business-external-id-taken.exception';
import { BusinessIdNotAcceptedException } from './errors/business-id-not-accepted.exception';
import { CreateOnboardingDto } from './dto/create-onboarding.dto';
import { CustomerIdNotAcceptedException } from './errors/customer-id-not-accepted.exception';
import { CustomerIdRequiredException } from './errors/customer-id-required.exception';
import { CustomerNotFoundException } from './errors/customer-not-found.exception';
import { CustomerDataDeliveryFailedException } from '../connectors/errors/customer-data-delivery-failed.exception';
import { ConnectorCallbackSupersededError } from '../connectors/errors/connector-callback-superseded.error';
import {
  createAdminOnboardingsPage,
  createAgreement,
  createAgreementSummary,
  createHarness,
  createListAdminOnboardingsQuery,
  createOnboarding,
  manager,
  CREATED_BUSINESS_ID,
  CREATED_CUSTOMER_ID,
  DEFAULT_ORGANIZATION_ID,
  DEFAULT_WORKFLOW_VERSION_ID,
} from './testing/onboardings-service.harness';
import type { ConnectorExecutionAuditProjection } from './onboardings.service';

describe('OnboardingsService', () => {
  const firstPageMeta = { pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } };

  it('lists all admin summaries without filters', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery();
    const rows = [createOnboarding({ id: 'onboarding-1' })];
    (harness.repository.findForAdmin as jest.Mock).mockResolvedValue(
      createAdminOnboardingsPage(rows),
    );

    const response = await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
    expect(response).toEqual({
      items: [
        {
          onboardingId: rows[0].id,
          workflowId: rows[0].getWorkflowKey(),
          workflowVersion: rows[0].getWorkflowVersionNumber(),
          status: rows[0].status,
          currentStep: rows[0].currentStep,
          expiresAt: rows[0].expiresAt,
          createdAt: rows[0].createdAt,
          updatedAt: rows[0].updatedAt,
          completedAt: rows[0].completedAt,
          rejectionReason: rows[0].rejectionReason,
          scores: {},
          customerId: null,
          agreementStatus: 'not_accepted',
          pendingConnector: null,
        },
      ],
      meta: firstPageMeta,
    });
  });

  it('reads one admin summary by id, in the shape the list reports it', async () => {
    const harness = createHarness();
    const row = createOnboarding({ id: 'onboarding-1' });
    (harness.repository.findByIdInOrganization as jest.Mock).mockResolvedValue(row);

    await expect(
      harness.service.getForAdmin(DEFAULT_ORGANIZATION_ID, 'onboarding-1'),
    ).resolves.toEqual({
      onboardingId: row.id,
      workflowId: row.getWorkflowKey(),
      workflowVersion: row.getWorkflowVersionNumber(),
      status: row.status,
      currentStep: row.currentStep,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      completedAt: row.completedAt,
      rejectionReason: row.rejectionReason,
      scores: {},
      customerId: null,
      agreementStatus: 'not_accepted',
      pendingConnector: null,
    });
    expect(harness.repository.findByIdInOrganization).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      'onboarding-1',
    );
  });

  it('reports an id that matches no onboarding as not found rather than an empty answer', async () => {
    const harness = createHarness();
    (harness.repository.findByIdInOrganization as jest.Mock).mockResolvedValue(null);

    await expect(harness.service.getForAdmin(DEFAULT_ORGANIZATION_ID, 'missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('lists approved admin summaries without filters', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({ status: 'approved' });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
  });

  it('passes the workflowId filter through to the repository', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({ workflowId: 'passport-check' });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
  });

  it('passes both filters through to the repository', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({
      status: 'approved',
      workflowId: 'passport-check',
    });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
  });

  it('passes the workflowVersion filter through to the repository', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({ workflowVersion: 7 });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
  });

  it('passes the currentStep filter through to the repository', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({ currentStep: 'confirm_identity' });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
  });

  it('passes the onboardingId filter through to the repository', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({
      onboardingId: '01912345-6789-7abc-8def-0123456789ab',
    });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      query,
    );
  });

  it('passes the requested page window through to the repository', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({ page: 3, limit: 50 });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    expect(harness.repository.findForAdmin).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      expect.objectContaining({ page: 3, limit: 50 }),
    );
  });

  it('reports the page window the repository resolved rather than recomputing one', async () => {
    const harness = createHarness();
    (harness.repository.findForAdmin as jest.Mock).mockResolvedValue(
      createAdminOnboardingsPage([createOnboarding()], {
        total: 21,
        page: 3,
        limit: 10,
        totalPages: 3,
      }),
    );

    const response = await harness.service.listForAdmin(
      DEFAULT_ORGANIZATION_ID,
      createListAdminOnboardingsQuery({ page: 3, limit: 10 }),
    );

    expect(response.items).toHaveLength(1);
    expect(response.meta).toEqual({
      pagination: { page: 3, limit: 10, total: 21, totalPages: 3 },
    });
  });

  it('passes the validated mixed filters to the repository unchanged', async () => {
    const harness = createHarness();
    const query = createListAdminOnboardingsQuery({
      status: 'approved',
      workflowId: 'passport-check',
      workflowVersion: 3,
      currentStep: 'confirm_identity',
      onboardingId: '01912345-6789-7abc-8def-0123456789ab',
    });

    await harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, query);

    const [managerArg, organizationIdArg, filtersArg] = (
      harness.repository.findForAdmin as jest.Mock
    ).mock.calls[0];
    expect(managerArg).toBe(manager);
    expect(organizationIdArg).toBe(DEFAULT_ORGANIZATION_ID);
    expect(filtersArg).toBe(query);
  });

  it('returns an empty page when the repository returns no rows', async () => {
    const harness = createHarness();

    await expect(
      harness.service.listForAdmin(DEFAULT_ORGANIZATION_ID, createListAdminOnboardingsQuery()),
    ).resolves.toEqual({
      items: [],
      meta: { pagination: { page: 1, limit: 20, total: 0, totalPages: 0 } },
    });
  });

  it('reports the parked connector by id, name, order and park time, never its provider reference', async () => {
    const harness = createHarness();
    const row = createOnboarding({
      id: 'onboarding-3',
      pendingConnector: {
        connectorId: 'veriff_kyc',
        connectorName: 'kyc_step',
        connectorOrder: 2,
        providerReference: 'session-secret',
        parkedAt: '2026-10-08T10:00:00.000Z',
      },
    });
    (harness.repository.findByIdInOrganization as jest.Mock).mockResolvedValue(row);

    const summary = await harness.service.getForAdmin(DEFAULT_ORGANIZATION_ID, 'onboarding-3');

    expect(summary.pendingConnector).toEqual({
      connectorId: 'veriff_kyc',
      connectorName: 'kyc_step',
      connectorOrder: 2,
      parkedAt: '2026-10-08T10:00:00.000Z',
    });
    expect(JSON.stringify(summary)).not.toContain('session-secret');
  });

  it('reports a park written before the time was recorded with a null park time', async () => {
    const harness = createHarness();
    const row = createOnboarding({
      id: 'onboarding-3',
      pendingConnector: { connectorId: 'veriff_kyc', connectorName: 'kyc_step', connectorOrder: 2 },
    });
    (harness.repository.findByIdInOrganization as jest.Mock).mockResolvedValue(row);

    const summary = await harness.service.getForAdmin(DEFAULT_ORGANIZATION_ID, 'onboarding-3');

    expect(summary.pendingConnector?.parkedAt).toBeNull();
  });

  it('maps lifecycle summaries and omits context even when the entity contains data', async () => {
    const harness = createHarness();
    const entity = createOnboarding({
      id: 'onboarding-2',
      context: { secret: 'payload' },
      createdAt: new Date('2026-07-16T12:00:00.000Z'),
      updatedAt: new Date('2026-07-16T12:30:00.000Z'),
      completedAt: new Date('2026-07-17T00:00:00.000Z'),
    });
    (harness.repository.findForAdmin as jest.Mock).mockResolvedValue(
      createAdminOnboardingsPage([entity]),
    );

    const response = await harness.service.listForAdmin(
      DEFAULT_ORGANIZATION_ID,
      createListAdminOnboardingsQuery(),
    );

    expect(response).toEqual({
      items: [
        {
          onboardingId: entity.id,
          workflowId: entity.getWorkflowKey(),
          workflowVersion: entity.getWorkflowVersionNumber(),
          status: entity.status,
          currentStep: entity.currentStep,
          expiresAt: entity.expiresAt,
          createdAt: entity.createdAt,
          updatedAt: entity.updatedAt,
          completedAt: entity.completedAt,
          rejectionReason: entity.rejectionReason,
          scores: {},
          customerId: null,
          agreementStatus: 'not_accepted',
          pendingConnector: null,
        },
      ],
      meta: firstPageMeta,
    });
    expect(response.items[0]).not.toHaveProperty('context');
    expect(response.items[0]).not.toHaveProperty('id');
  });

  it('creates the initial row in a transaction and returns the initial state', async () => {
    const harness = createHarness();
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    const response = await harness.service.start({ workflowId: 'unused-name' }, null);

    expect(harness.transaction).toHaveBeenCalledTimes(1);
    expect(harness.workflowRegistryService.resolveForStart).toHaveBeenCalledWith(
      DEFAULT_ORGANIZATION_ID,
      'unused-name',
    );
    expect(harness.workflow.initialize).toHaveBeenCalledWith();
    expect(harness.repository.createInitial).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        id: response.onboardingId,
        organizationId: DEFAULT_ORGANIZATION_ID,
        workflowVersionId: DEFAULT_WORKFLOW_VERSION_ID,
        status: 'awaiting_user',
        currentStep: 'capture_alias',
        context: {},
        expiresAt: null,
        completedAt: null,
        rejectionReason: null,
        scores: {},
        pendingConnector: null,
      }),
    );
    expect(response).toEqual({
      onboardingId: expect.any(String),
      status: 'awaiting_user',
      currentStep: 'capture_alias',
      expiresAt: null,
    });
  });

  it("starts on the key's organization without resolving the default one", async () => {
    const harness = createHarness();
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    await harness.service.start({ workflowId: 'unused-name' }, 'org_key');

    expect(harness.organizationsRepository.getDefaultId).not.toHaveBeenCalled();
    expect(harness.workflowRegistryService.resolveForStart).toHaveBeenCalledWith(
      'org_key',
      'unused-name',
    );
    expect(harness.repository.createInitial).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ organizationId: 'org_key' }),
    );
  });

  it('writes a start lifecycle event inside the transaction before notifying', async () => {
    const harness = createHarness();
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    await harness.service.start({ workflowId: 'unused-name' }, null);

    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.auditService.log).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'onboarding.started',
        onboarding: expect.objectContaining({
          workflowId: 'passport-check',
          workflowVersion: 3,
          status: 'awaiting_user',
          currentStep: 'capture_alias',
        }),
        appliedStep: null,
      }),
    );
    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'transaction:resolved',
      'notify:called',
    ]);
  });

  it('reports WORKFLOW_NOT_FOUND for a key only another organization holds', async () => {
    const harness = createHarness({
      workflowRegistryOverrides: {
        resolveForStart: jest.fn().mockImplementation(async (organizationId: string) => {
          if (organizationId !== 'org_a') {
            throw new WorkflowNotFoundException();
          }
          return { workflow: createHarness().workflow, versionId: DEFAULT_WORKFLOW_VERSION_ID };
        }),
      },
    });

    await expect(harness.service.start({ workflowId: 'a-only' }, 'org_b')).rejects.toMatchObject({
      response: { code: 'WORKFLOW_NOT_FOUND' },
      status: 404,
    });
    expect(harness.transaction).not.toHaveBeenCalled();
  });

  it("starts the organization's own workflow and agreement versions when both hold the key", async () => {
    const termsB = createAgreement({ id: 'agreement-terms-b', key: 'eu-b2c-terms', version: 7 });
    const harness = createHarness({
      workflowOverrides: {
        getDeclaredAgreementKeys: jest.fn().mockReturnValue(['eu-b2c-terms']),
      },
      latestAgreements: [termsB],
    });
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    await harness.service.start({ workflowId: 'shared-key' }, 'org_b');

    expect(harness.workflowRegistryService.resolveForStart).toHaveBeenCalledWith(
      'org_b',
      'shared-key',
    );
    expect(harness.agreementsService.findLatestForKeys).toHaveBeenCalledWith(manager, 'org_b', [
      'eu-b2c-terms',
    ]);
    expect(harness.agreementsService.linkPending).toHaveBeenCalledWith(
      manager,
      termsB,
      expect.any(String),
      'onboarding_start',
    );
  });

  it('returns distinct ids for separate accepted starts', async () => {
    const harness = createHarness();
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    const first = await harness.service.start({ workflowId: 'first' }, null);
    const second = await harness.service.start({ workflowId: 'second' }, null);

    expect(first.onboardingId).not.toBe(second.onboardingId);
    expect(harness.repository.createInitial).toHaveBeenCalledTimes(2);
  });

  it('does not generate an id or persist when workflow initialization fails', async () => {
    const harness = createHarness({
      workflowRegistryOverrides: {
        resolveForStart: jest.fn().mockImplementation(() => {
          throw new WorkflowNotFoundException();
        }),
      },
    });

    await expect(harness.service.start({ workflowId: 'missing' }, null)).rejects.toMatchObject({
      response: {
        code: 'WORKFLOW_NOT_FOUND',
        message: 'WORKFLOW_NOT_FOUND',
      },
      status: 404,
    });
    expect(harness.transaction).not.toHaveBeenCalled();
    expect(harness.repository.createInitial).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
  });

  it('bubbles onboarding persistence errors from start without mutating state', async () => {
    const harness = createHarness();
    (harness.repository.createInitial as jest.Mock).mockRejectedValue(new Error('db write failed'));

    await expect(harness.service.start({ workflowId: 'passport-check' }, null)).rejects.toThrow(
      'db write failed',
    );

    expect(harness.repository.createInitial).toHaveBeenCalledTimes(1);
  });

  it('links every family the workflow declares, at its latest version, inside the creation transaction', async () => {
    const terms = createAgreement({ id: 'agreement-terms-v2', key: 'eu-b2c-terms', version: 2 });
    const privacy = createAgreement({
      id: 'agreement-privacy-v1',
      key: 'eu-b2c-privacy',
      type: 'privacy_notice',
    });
    const harness = createHarness({
      workflowOverrides: {
        getDeclaredAgreementKeys: jest.fn().mockReturnValue(['eu-b2c-terms', 'eu-b2c-privacy']),
      },
      latestAgreements: [terms, privacy],
    });
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    const response = await harness.service.start({ workflowId: 'terms-workflow' }, null);

    expect(harness.agreementsService.findLatestForKeys).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      ['eu-b2c-terms', 'eu-b2c-privacy'],
    );
    expect(harness.agreementsService.linkPending).toHaveBeenNthCalledWith(
      1,
      manager,
      terms,
      response.onboardingId,
      'onboarding_start',
    );
    expect(harness.agreementsService.linkPending).toHaveBeenNthCalledWith(
      2,
      manager,
      privacy,
      response.onboardingId,
      'onboarding_start',
    );
    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'agreement:link',
      'agreement:link',
      'transaction:resolved',
      'notify:called',
    ]);
  });

  it('leaves the links a start creates silent, so only the state change notifies', async () => {
    const harness = createHarness({
      workflowOverrides: {
        getDeclaredAgreementKeys: jest.fn().mockReturnValue(['eu-b2c-terms']),
      },
      latestAgreements: [createAgreement()],
    });
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    await harness.service.start({ workflowId: 'terms-workflow' }, null);

    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledTimes(1);
  });

  it('refuses to start against a declared family nobody has published, creating no onboarding', async () => {
    const harness = createHarness({
      workflowOverrides: {
        getDeclaredAgreementKeys: jest.fn().mockReturnValue(['eu-b2c-terms']),
      },
    });

    await expect(
      harness.service.start({ workflowId: 'terms-workflow' }, null),
    ).rejects.toMatchObject({
      response: {
        code: 'AGREEMENT_NOT_PUBLISHED',
        message: 'AGREEMENT_NOT_PUBLISHED',
        key: 'eu-b2c-terms',
      },
      status: 503,
    });
    expect(harness.repository.createInitial).not.toHaveBeenCalled();
    expect(harness.agreementsService.linkPending).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
  });

  it('asks nothing of the agreements feature when the workflow declares no family', async () => {
    const harness = createHarness();
    (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

    await harness.service.start({ workflowId: 'passport-check' }, null);

    expect(harness.agreementsService.findLatestForKeys).not.toHaveBeenCalled();
    expect(harness.agreementsService.linkPending).not.toHaveBeenCalled();
  });

  it('accepts the declared agreement when the applied step ticked its marker', async () => {
    const onboarding = createOnboarding();
    const terms = createAgreement({ id: 'agreement-terms-v2', version: 2 });
    const harness = createHarness({
      onboarding,
      latestAgreements: [terms],
      workflowOverrides: {
        findStepAgreements: jest
          .fn()
          .mockReturnValue([
            { key: 'eu-b2c-terms', step: 'accept_terms', acceptedWhen: 'acceptedTerms' },
          ]),
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.accepted({ acceptedTerms: true }, 'accept_terms', {
            context: { acceptedTerms: true },
            status: 'awaiting_user',
            currentStep: 'confirm_identity',
            completedAt: null,
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          }),
        ),
      },
    });

    await harness.service.submit('onboarding-id', { acceptedTerms: true });

    expect(harness.workflow.findStepAgreements).toHaveBeenCalledWith('accept_terms');
    expect(harness.agreementsService.findForOnboarding).toHaveBeenCalledWith(
      manager,
      onboarding.organizationId,
      onboarding.id,
      ['eu-b2c-terms'],
    );
    expect(harness.agreementsService.findLatestForKeys).not.toHaveBeenCalled();
    expect(harness.onboardingAgreementsRepository.acceptLink).toHaveBeenCalledWith(
      manager,
      terms,
      onboarding.id,
      expect.any(Date),
    );
    expect(harness.auditService.logAgreement).toHaveBeenCalledWith(manager, {
      action: 'agreement.accepted',
      resourceId: onboarding.id,
      metadata: {
        agreementId: 'agreement-terms-v2',
        key: 'eu-b2c-terms',
        version: 2,
        origin: 'step_submit',
      },
    });
    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'agreement:accept',
      'audit:agreement',
      'transaction:resolved',
      'notify:called',
    ]);
  });

  describe('dropping the local record at finish', () => {
    const finishedState = {
      context: { acceptedTerms: true },
      status: 'approved' as const,
      currentStep: null,
      completedAt: new Date('2026-07-20T10:00:00.000Z'),
      rejectionReason: null,
      scores: {},
      pendingConnector: null,
    };

    it('drops after the finishing submit and erases the documents after the commit, before notify', async () => {
      const onboarding = createOnboarding();
      const harness = createHarness({ onboarding, localRecordDrops: true });
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.accepted({}, 'capture_alias', finishedState),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.localRecordDropService.dropIfDue).toHaveBeenCalledWith(manager, onboarding);
      expect(harness.repository.saveLocked).toHaveBeenCalledTimes(2);
      expect(harness.localRecordDropService.eraseDocuments).toHaveBeenCalledWith(onboarding.id);
      expect(harness.transactionOrder).toEqual([
        'transaction:start',
        'audit:write',
        'local_record:drop',
        'transaction:resolved',
        'local_record:erase',
        'notify:called',
      ]);
    });

    it('drops after an approval that finishes the onboarding', async () => {
      const onboarding = createOnboarding({ currentStep: 'manual_review' });
      const harness = createHarness({
        onboarding,
        localRecordDrops: true,
        workflowOverrides: {
          evaluateManual: jest
            .fn()
            .mockReturnValue(WorkflowEvaluationResult.accepted({}, 'manual_review', finishedState)),
        },
      });

      await harness.service.manualReview(
        DEFAULT_ORGANIZATION_ID,
        'onboarding-id',
        'manual.approve',
      );

      expect(harness.localRecordDropService.dropIfDue).toHaveBeenCalledWith(manager, onboarding);
      expect(harness.localRecordDropService.eraseDocuments).toHaveBeenCalledWith(onboarding.id);
    });

    it('does not erase or re-save when nothing was dropped', async () => {
      const onboarding = createOnboarding();
      const harness = createHarness({ onboarding });

      await harness.service.submit('onboarding-id', {});

      expect(harness.localRecordDropService.dropIfDue).toHaveBeenCalledWith(manager, onboarding);
      expect(harness.repository.saveLocked).toHaveBeenCalledTimes(1);
      expect(harness.localRecordDropService.eraseDocuments).not.toHaveBeenCalled();
    });

    it('records an agreement accepted on the finishing step before the drop', async () => {
      const onboarding = createOnboarding();
      const terms = createAgreement({ id: 'agreement-terms-v2', version: 2 });
      const harness = createHarness({
        onboarding,
        latestAgreements: [terms],
        localRecordDrops: true,
        workflowOverrides: {
          findStepAgreements: jest
            .fn()
            .mockReturnValue([
              { key: 'eu-b2c-terms', step: 'accept_terms', acceptedWhen: 'acceptedTerms' },
            ]),
          evaluate: jest
            .fn()
            .mockResolvedValue(
              WorkflowEvaluationResult.accepted(
                { acceptedTerms: true },
                'accept_terms',
                finishedState,
              ),
            ),
        },
      });

      await harness.service.submit('onboarding-id', { acceptedTerms: true });

      expect(harness.onboardingAgreementsRepository.acceptLink).toHaveBeenCalledTimes(1);
      expect(harness.transactionOrder).toEqual([
        'transaction:start',
        'audit:write',
        'agreement:accept',
        'audit:agreement',
        'local_record:drop',
        'transaction:resolved',
        'local_record:erase',
        'notify:called',
      ]);
    });
  });

  it('leaves the link pending when the applied step did not tick its marker', async () => {
    const harness = createHarness({
      onboarding: createOnboarding(),
      latestAgreements: [createAgreement()],
      workflowOverrides: {
        findStepAgreements: jest
          .fn()
          .mockReturnValue([
            { key: 'eu-b2c-terms', step: 'accept_terms', acceptedWhen: 'acceptedTerms' },
          ]),
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.accepted({ acceptedTerms: false }, 'accept_terms', {
            context: { acceptedTerms: false },
            status: 'awaiting_user',
            currentStep: 'confirm_identity',
            completedAt: null,
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          }),
        ),
      },
    });

    await harness.service.submit('onboarding-id', { acceptedTerms: false });

    expect(harness.onboardingAgreementsRepository.acceptLink).not.toHaveBeenCalled();
    expect(harness.auditService.logAgreement).not.toHaveBeenCalled();
  });

  it('issues no agreement query for a step no declaration binds to', async () => {
    const harness = createHarness({
      onboarding: createOnboarding(),
      workflowOverrides: {
        findStepAgreements: jest.fn().mockReturnValue([]),
      },
    });

    await harness.service.submit('onboarding-id', { contactAddress: 'person@example.com' });

    expect(harness.agreementsService.findForOnboarding).not.toHaveBeenCalled();
    expect(harness.onboardingAgreementsRepository.acceptLink).not.toHaveBeenCalled();
  });

  it('refuses another organization onboarding exactly as an unknown id, audit row included', async () => {
    const harness = createHarness({ onboarding: createOnboarding({ organizationId: 'org_a' }) });

    const thrown = await harness.service
      .submit('onboarding-1', {}, undefined, 'org_b')
      .catch((caught: unknown) => caught);

    expect(thrown).toBeInstanceOf(NotFoundException);
    expect(thrown).toMatchObject({ response: { code: 'ONBOARDING_NOT_FOUND' } });
    expect(isAuditRecorded(thrown)).toBe(true);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'submit',
      outcome: 'onboarding_not_found',
      resourceId: 'onboarding-1',
    });
    expect(harness.repository.lockAndRefreshPreflight).not.toHaveBeenCalled();
    expect(harness.workflowRegistryService.getByVersionId).not.toHaveBeenCalled();
  });

  it('returns the stable not-found error for an unknown onboarding', async () => {
    const harness = createHarness();

    await expect(harness.service.submit('missing', {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(harness.service.submit('missing', {})).rejects.toMatchObject({
      response: {
        code: 'ONBOARDING_NOT_FOUND',
        message: 'ONBOARDING_NOT_FOUND',
      },
    });
    expect(harness.repository.findById).toHaveBeenCalledWith(manager, 'missing');
    expect(harness.repository.lockAndRefreshPreflight).not.toHaveBeenCalled();
    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.workflowRegistryService.getByVersionId).not.toHaveBeenCalled();
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(2);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenNthCalledWith(1, harness.dataSource, {
      operation: 'submit',
      outcome: 'onboarding_not_found',
      resourceId: 'missing',
    });
    expect(harness.auditService.logRejectedAttempt).toHaveBeenNthCalledWith(2, harness.dataSource, {
      operation: 'submit',
      outcome: 'onboarding_not_found',
      resourceId: 'missing',
    });
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notifyError).not.toHaveBeenCalled();

    const thrownError = await harness.service
      .submit('missing', {})
      .catch((caught: unknown) => caught);
    expect(isAuditRecorded(thrownError)).toBe(true);
  });

  it('writes an applied callback audit event for callback-driven submit persistence', async () => {
    const onboarding = createOnboarding({ currentStep: 'capture_alias' });
    const harness = createHarness({ onboarding });
    const expectedConnectorExecutionResult: ConnectorExecutionAuditProjection = {
      status: 'accepted',
    };

    await expect(
      harness.service.submit(
        'onboarding-id',
        { email: 'person@example.com' },
        {
          providerIdentity: 'mock_async_callback',
          resolvedConnector: { connectorOrder: 1, result: ConnectorExecutionResult.accepted() },
        },
      ),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });

    expect((harness.auditService as jest.Mocked<AuditService>).logWebhook).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'webhook.inbound_callback_applied',
        resourceType: 'onboarding',
        metadata: {
          providerIdentity: 'mock_async_callback',
          connectorOrder: 1,
          submittedData: { email: 'person@example.com' },
          connectorExecutionResult: expectedConnectorExecutionResult,
          outcome: 'persisted',
        },
      }),
    );
  });

  it('rolls back callback-driven submit side effects when applied audit persistence fails', async () => {
    const onboarding = createOnboarding({ currentStep: 'capture_alias' });
    const harness = createHarness({ onboarding });
    const appliedAuditFailure = new Error('applied audit failed');
    (harness.auditService.logWebhook as jest.Mock).mockRejectedValueOnce(appliedAuditFailure);

    await expect(
      harness.service.submit(
        'onboarding-id',
        { email: 'person@example.com' },
        {
          providerIdentity: 'mock_async_callback',
          resolvedConnector: { connectorOrder: 1, result: ConnectorExecutionResult.accepted() },
        },
      ),
    ).rejects.toBe(appliedAuditFailure);

    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      appliedAuditFailure,
      onboarding,
      harness.workflow,
    );
  });

  it('does not run post-commit async start or notify when submit transaction rolls back', async () => {
    const onboarding = createOnboarding({ currentStep: 'capture_alias' });
    const harness = createHarness({
      onboarding,
    });
    const rollbackError = new Error('rollback');
    (harness.repository.saveLocked as jest.Mock).mockRejectedValueOnce(rollbackError);
    await expect(
      harness.service.submit('onboarding-id', { email: 'person@example.com' }),
    ).rejects.toBe(rollbackError);

    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      rollbackError,
      onboarding,
      harness.workflow,
    );
  });

  it('uses the single preflight onboarding object for runtime evaluation and persistence', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        getActiveFileFieldMetadata: jest.fn().mockReturnValue(undefined),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', {
        contactAddress: 'person@example.com',
      }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });
    expect(harness.workflowRegistryService.getByVersionId).toHaveBeenCalledWith(
      DEFAULT_WORKFLOW_VERSION_ID,
    );
    expect(harness.workflow.evaluate).toHaveBeenCalledWith({
      currentStep: 'capture_alias',
      submittedData: { contactAddress: 'person@example.com' },
      onboardingContext: {},
      onboardingId: onboarding.id,
      onboardingScores: onboarding.scores,
      customerId: null,
      customerExternalId: null,
      customerEssentials: null,
    });
    expect(harness.repository.findById).toHaveBeenCalledWith(manager, 'onboarding-id');
    expect(harness.repository.lockAndRefreshPreflight).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
    expect(onboarding.context).toEqual({ contactAddress: 'person@example.com' });

    (harness.workflow.evaluate as jest.Mock).mockResolvedValueOnce(
      WorkflowEvaluationResult.accepted({ identityConfirmed: true }, 'confirm_identity', {
        context: {
          contactAddress: 'person@example.com',
          identityConfirmed: true,
        },
        status: 'approved',
        currentStep: null,
        completedAt: new Date('2026-07-20T10:00:00.000Z'),
        rejectionReason: null,
        scores: {},
        pendingConnector: null,
      }),
    );
    await expect(
      harness.service.submit('onboarding-id', {
        identityConfirmed: true,
      }),
    ).resolves.toEqual({
      appliedStep: 'confirm_identity',
      status: 'approved',
      currentStep: null,
      rejectionReason: null,
    });
    expect(onboarding.context).toEqual({
      contactAddress: 'person@example.com',
      identityConfirmed: true,
    });
    expect(onboarding.completedAt).toEqual(new Date('2026-07-20T10:00:00.000Z'));
    expect(harness.transaction).toHaveBeenCalledTimes(2);
    expect(harness.repository.saveLocked).toHaveBeenCalledTimes(2);
    expect(harness.workflowRegistryService.getByVersionId).toHaveBeenCalledTimes(2);
  });

  it('passes the resolved connector result through to workflow evaluation as the minimal continuation bridge', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        getActiveFileFieldMetadata: jest.fn().mockReturnValue(undefined),
      },
    });
    const resolvedResult = ConnectorExecutionResult.accepted();

    await harness.service.submit('onboarding-id', { acceptedTerms: true }, {
      resolvedConnector: { connectorOrder: 1, result: resolvedResult },
    } as const);

    expect(harness.workflow.evaluate).toHaveBeenCalledWith({
      currentStep: 'capture_alias',
      submittedData: { acceptedTerms: true },
      onboardingContext: {},
      onboardingId: onboarding.id,
      onboardingScores: onboarding.scores,
      customerId: null,
      customerExternalId: null,
      customerEssentials: null,
      continuation: {
        resolvedConnector: {
          connectorOrder: 1,
          result: resolvedResult,
        },
      },
    });
  });

  it('persists submit transition audit and notifies after the transaction', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.accepted(
            { contactAddress: 'person@example.com' },
            'capture_alias',
            {
              context: { contactAddress: 'person@example.com' },
              status: 'awaiting_user',
              currentStep: 'confirm_identity',
              completedAt: null,
              rejectionReason: null,
              scores: { risk: 65 },
              pendingConnector: null,
            },
            { status: 'success', target: 'confirm_identity' },
          ),
        ),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', {
        contactAddress: 'person@example.com',
      }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });

    expect(onboarding.scores).toEqual({ risk: 65 });
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledWith(
      onboarding,
      harness.workflow,
    );
    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.auditService.log).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'onboarding.state_transition',
        previousOnboarding: {
          id: onboarding.id,
          workflowId: onboarding.getWorkflowKey(),
          workflowVersion: onboarding.getWorkflowVersionNumber(),
          status: 'awaiting_user',
          currentStep: 'capture_alias',
          scores: {},
        },
        newOnboarding: {
          id: onboarding.id,
          workflowId: onboarding.getWorkflowKey(),
          workflowVersion: onboarding.getWorkflowVersionNumber(),
          status: onboarding.status,
          currentStep: onboarding.currentStep,
          scores: onboarding.scores,
        },
        appliedStep: 'capture_alias',
      }),
    );
    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'transaction:resolved',
      'notify:called',
    ]);
  });

  it('propagates accepted-submit persistence write failure without notify delivery', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({ onboarding });
    const writeFailure = new Error('transition write failed');
    (harness.auditService.log as jest.Mock).mockRejectedValueOnce(writeFailure);

    await expect(
      harness.service.submit('onboarding-id', {
        contactAddress: 'person@example.com',
      }),
    ).rejects.toBe(writeFailure);

    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.transactionOrder).toEqual(['transaction:start', 'notifyError:called']);
  });

  it('notifies after the transaction and avoids routing it through notifyError', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({ onboarding });
    (harness.onboardingWebhookService.notify as jest.Mock).mockImplementationOnce(async () => {
      harness.transactionOrder.push('notify:called');
    });

    await expect(
      harness.service.submit('onboarding-id', {
        contactAddress: 'person@example.com',
      }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });

    expect(harness.repository.saveLocked).toHaveBeenCalledTimes(1);
    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).not.toHaveBeenCalled();
    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'transaction:resolved',
      'notify:called',
    ]);

    const saveCall = (harness.repository.saveLocked as jest.Mock).mock.invocationCallOrder[0];
    const auditCall = (harness.auditService.log as jest.Mock).mock.invocationCallOrder[0];
    const notifyCall = (harness.onboardingWebhookService.notify as jest.Mock).mock
      .invocationCallOrder[0];
    expect(saveCall).toBeLessThan(auditCall);
    expect(auditCall).toBeLessThan(notifyCall);

    expect(onboarding.context).toEqual({ contactAddress: 'person@example.com' });
    expect(onboarding.status).toBe('awaiting_user');
    expect(onboarding.currentStep).toBe('confirm_identity');
    expect(onboarding.rejectionReason).toBeNull();
    expect(onboarding.completedAt).toBeNull();
  });

  it('accepts a submitted file reference after workflow evaluation without extra service validation', async () => {
    const onboarding = createOnboarding({
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.accepted(
            {
              identityDocument: '01912345-6789-7abc-8def-0fedcba98765',
              documentLabel: 'passport',
            },
            'capture_alias',
            {
              context: {
                existing: 'value',
                identityDocument: '01912345-6789-7abc-8def-0fedcba98765',
                documentLabel: 'passport',
              },
              status: 'approved',
              currentStep: null,
              completedAt: new Date('2026-07-20T12:00:00.000Z'),
              rejectionReason: null,
              scores: {},
              pendingConnector: null,
            },
          ),
        ),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', {
        identityDocument: '01912345-6789-7abc-8def-0fedcba98765',
        documentLabel: 'passport',
      }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'approved',
      currentStep: null,
      rejectionReason: null,
    });
    expect(onboarding.context).toEqual({
      existing: 'value',
      identityDocument: '01912345-6789-7abc-8def-0fedcba98765',
      documentLabel: 'passport',
    });
    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
  });

  it('refreshes the same preflight entity under lock before submit evaluation', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_user',
      currentStep: 'capture_alias',
      context: { stale: true },
      completedAt: null,
    });
    const harness = createHarness({ onboarding });
    const expectedTransition = { status: 'success', target: 'confirm_identity' } as const;
    let transitionDuringRefresh: unknown;
    onboarding.setLifecycleTakenTransition(expectedTransition);
    onboarding.capturePreMutationWebhookSnapshot();

    (harness.repository.lockAndRefreshPreflight as jest.Mock).mockImplementationOnce(
      async (_tx, entity) => {
        transitionDuringRefresh = entity.getLifecycleTakenTransition();
        Object.assign(entity, {
          status: 'awaiting_manual_review',
          currentStep: 'manual_review',
          context: { persisted: 'db-state' },
          completedAt: null,
        });
      },
    );

    await expect(
      harness.service.submit('onboarding-id', { manualDecision: 'approve' }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });

    const evaluateInput = (harness.workflow.evaluate as jest.Mock).mock.calls[0][0];
    expect(harness.repository.lockAndRefreshPreflight).toHaveBeenCalledWith(manager, onboarding);
    expect(evaluateInput).toEqual(
      expect.objectContaining({
        currentStep: 'manual_review',
        onboardingContext: { persisted: 'db-state' },
      }),
    );
    expect(transitionDuringRefresh).toEqual(expectedTransition);
    expect(onboarding.getLifecycleTakenTransition()).toEqual(expectedTransition);
    expect(onboarding.getPreMutationWebhookSnapshot()).toEqual({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      completedAt: null,
    });
  });

  it('does not query document reservation on primitive-only submit', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        getActiveFileFieldMetadata: jest.fn().mockReturnValue(undefined),
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.accepted(
            { contactAddress: 'person@example.com' },
            'capture_alias',
            {
              context: { contactAddress: 'person@example.com' },
              status: 'awaiting_user',
              currentStep: 'confirm_identity',
              completedAt: null,
              rejectionReason: null,
              scores: {},
              pendingConnector: null,
            },
          ),
        ),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', {
        contactAddress: 'person@example.com',
      }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });

    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
  });

  it('returns INVALID_STEP_DATA for retryable non-final verifyCode invalid-data and delegates notifyError', async () => {
    const onboarding = createOnboarding({
      context: { existing: 'value' },
      currentStep: 'verify_code',
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest
          .fn()
          .mockResolvedValueOnce(
            WorkflowEvaluationResult.retryableInvalidData(
              { verificationCode: ['INVALID'] },
              'verify_code',
            ),
          )
          .mockResolvedValueOnce(
            WorkflowEvaluationResult.accepted(
              { otpConfirmed: true },
              'verify_code',
              {
                context: { existing: 'value', otpConfirmed: true },
                status: 'approved',
                currentStep: null,
                completedAt: new Date('2026-07-20T10:00:00.000Z'),
                rejectionReason: null,
                scores: {},
                pendingConnector: null,
              },
              { status: 'success', target: 'approved' },
            ),
          ),
      },
    });

    const firstAttempt = harness.service.submit('onboarding-id', { verificationCode: '000000' });
    await expect(firstAttempt).rejects.toBeInstanceOf(BadRequestException);
    await expect(firstAttempt).rejects.toMatchObject({
      response: {
        code: 'INVALID_STEP_DATA',
        message: 'INVALID_STEP_DATA',
        errors: { verificationCode: ['INVALID'] },
      },
      status: 400,
    });

    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.auditService.log).not.toHaveBeenCalled();
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'submit',
      outcome: 'retryable_invalid_data',
      resourceId: 'onboarding-id',
    });
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      expect.any(BadRequestException),
      onboarding,
      harness.workflow,
    );
    expect(onboarding.status).toBe('awaiting_user');
    expect(onboarding.currentStep).toBe('verify_code');
    expect(onboarding.context).toEqual({ existing: 'value' });

    await expect(
      harness.service.submit('onboarding-id', { verificationCode: '123456' }),
    ).resolves.toEqual({
      appliedStep: 'verify_code',
      status: 'approved',
      currentStep: null,
      rejectionReason: null,
    });

    expect(harness.workflow.evaluate).toHaveBeenCalledTimes(2);
    expect(harness.repository.saveLocked).toHaveBeenCalledTimes(1);
    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledTimes(1);
    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(onboarding.status).toBe('approved');
    expect(onboarding.currentStep).toBeNull();
    expect(onboarding.context).toEqual({ existing: 'value', otpConfirmed: true });
    expect(onboarding.rejectionReason).toBeNull();
    expect(onboarding.completedAt).toEqual(new Date('2026-07-20T10:00:00.000Z'));
  });

  it('persists invalid UNKNOWN_STATE results with nullable appliedStep for missing server-held state', async () => {
    const onboarding = createOnboarding({
      context: { email: 'person@example.com' },
      currentStep: 'verify_code',
    });
    const rootNotifyWebhook = { path: 'root-state-changed' };
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        getRootNotifyWebhook: jest.fn().mockReturnValue(rootNotifyWebhook),
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.terminalInvalid('UNKNOWN_STATE', {
            nextState: {
              context: { email: 'person@example.com' },
              status: 'invalid',
              currentStep: null,
              completedAt: new Date('2026-07-20T10:00:00.000Z'),
              rejectionReason: null,
              scores: {},
              pendingConnector: null,
            },
          }),
        ),
      },
    });

    await expect(harness.service.submit('onboarding-id', null)).resolves.toEqual({
      appliedStep: null,
      status: 'invalid',
      currentStep: null,
      rejectionReason: null,
    });

    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledTimes(1);
    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(onboarding.status).toBe('invalid');
    expect(onboarding.currentStep).toBeNull();
    expect(onboarding.context).toEqual({ email: 'person@example.com' });
    expect(onboarding.completedAt).toEqual(new Date('2026-07-20T10:00:00.000Z'));
  });

  it('throws UnknownWorkflowEvaluationException and delegates notifyError', async () => {
    const onboarding = createOnboarding({
      context: { existing: 'value' },
      currentStep: 'verify_code',
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest.fn().mockResolvedValue(WorkflowEvaluationResult.unknownEvaluation()),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', { verificationCode: '123456' }),
    ).rejects.toMatchObject({
      response: {
        code: 'UNKNOWN_WORKFLOW_EVALUATION',
        message: 'UNKNOWN_WORKFLOW_EVALUATION',
      },
      status: 409,
    });

    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      expect.any(ConflictException),
      onboarding,
      harness.workflow,
    );
  });

  it('uses nextState.rejectionReason when a rejected result accessor reason differs', async () => {
    const onboarding = createOnboarding({
      context: { email: 'person@example.com' },
      currentStep: 'verify_code',
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.rejected(
            {},
            'verify_code',
            {
              context: { email: 'person@example.com' },
              status: 'rejected',
              currentStep: null,
              completedAt: new Date('2026-07-20T09:00:00.000Z'),
              rejectionReason: 'CHALLENGE_EXPIRED',
              scores: {},
              pendingConnector: null,
            },
            'ATTEMPTS_EXHAUSTED',
          ),
        ),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', { verificationCode: '000000' }),
    ).resolves.toEqual({
      appliedStep: 'verify_code',
      status: 'rejected',
      currentStep: null,
      rejectionReason: 'CHALLENGE_EXPIRED',
    });

    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.auditService.log).toHaveBeenCalledTimes(1);
    expect(harness.auditService.log).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'onboarding.state_transition',
        previousOnboarding: {
          id: onboarding.id,
          workflowId: onboarding.getWorkflowKey(),
          workflowVersion: onboarding.getWorkflowVersionNumber(),
          status: 'awaiting_user',
          currentStep: 'verify_code',
          scores: {},
        },
        newOnboarding: {
          id: onboarding.id,
          workflowId: onboarding.getWorkflowKey(),
          workflowVersion: onboarding.getWorkflowVersionNumber(),
          status: onboarding.status,
          currentStep: onboarding.currentStep,
          scores: onboarding.scores,
        },
        appliedStep: 'verify_code',
      }),
    );
    expect(onboarding.status).toBe('rejected');
    expect(onboarding.currentStep).toBeNull();
    expect(onboarding.rejectionReason).toBe('CHALLENGE_EXPIRED');
  });

  it('persists null rejection reasons for non-rejected results', async () => {
    const onboarding = createOnboarding({ currentStep: 'capture_alias' });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest.fn().mockResolvedValue(
          WorkflowEvaluationResult.accepted(
            { contactAddress: 'person@example.com' },
            'capture_alias',
            {
              context: { contactAddress: 'person@example.com' },
              status: 'awaiting_user',
              currentStep: 'confirm_identity',
              completedAt: null,
              rejectionReason: null,
              scores: {},
              pendingConnector: null,
            },
          ),
        ),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', { contactAddress: 'person@example.com' }),
    ).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });

    expect(onboarding.rejectionReason).toBeNull();
  });

  it('awaits runtime evaluation before applying onboarding mutations and save', async () => {
    let resolveEvaluation: ((value: WorkflowEvaluationResult) => void) | undefined;
    const onboarding = createOnboarding();
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        getActiveFileFieldMetadata: jest.fn().mockReturnValue(undefined),
        evaluate: jest.fn().mockImplementation(
          () =>
            new Promise<WorkflowEvaluationResult>((resolve) => {
              resolveEvaluation = resolve;
            }),
        ),
      },
    });

    const submitPromise = harness.service.submit('onboarding-id', {
      contactAddress: 'person@example.com',
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(harness.repository.saveLocked).not.toHaveBeenCalled();

    expect(resolveEvaluation).toBeDefined();
    resolveEvaluation!(
      WorkflowEvaluationResult.accepted({ contactAddress: 'person@example.com' }, 'capture_alias', {
        context: { contactAddress: 'person@example.com' },
        status: 'awaiting_user',
        currentStep: 'confirm_identity',
        completedAt: null,
        rejectionReason: null,
        scores: {},
        pendingConnector: null,
      }),
    );

    await expect(submitPromise).resolves.toEqual({
      appliedStep: 'capture_alias',
      status: 'awaiting_user',
      currentStep: 'confirm_identity',
      rejectionReason: null,
    });
    expect(harness.repository.saveLocked).toHaveBeenCalledTimes(1);
    expect(onboarding.context).toEqual({ contactAddress: 'person@example.com' });
  });

  it('rejects completed onboarding without invoking evaluate and delegates notifyError', async () => {
    const onboarding = createOnboarding({
      status: 'approved',
      currentStep: null,
      context: { contactAddress: 'person@example.com', identityConfirmed: true },
      completedAt: new Date('2026-07-16T12:00:00.000Z'),
    });
    const harness = createHarness({ onboarding });
    await expect(
      harness.service.submit('onboarding-id', { identityConfirmed: true }),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(harness.workflowRegistryService.getByVersionId).toHaveBeenCalledWith(
      DEFAULT_WORKFLOW_VERSION_ID,
    );
    expect(harness.workflow.evaluate).not.toHaveBeenCalled();
    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.auditService.log).not.toHaveBeenCalled();
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'submit',
      outcome: 'onboarding_completed',
      resourceId: 'onboarding-id',
    });
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      expect.any(ConflictException),
      onboarding,
      harness.workflow,
    );
    expect(onboarding).toMatchObject({
      status: 'approved',
      currentStep: null,
      context: { contactAddress: 'person@example.com', identityConfirmed: true },
    });
  });

  describe('a step parked on an asynchronous connector', () => {
    const park = {
      connectorName: 'kyc_step',
      connectorId: 'veriff_kyc',
      connectorOrder: 1,
      providerReference: 'session-1',
      parkedAt: '2026-10-08T10:00:00.000Z',
    };

    it('refuses a client submit with 409, audits it as a rejected attempt and never reaches the provider', async () => {
      const onboarding = createOnboarding({ pendingConnector: park });
      const harness = createHarness({ onboarding });

      const error: unknown = await harness.service
        .submit('onboarding-id', {})
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toEqual({
        code: 'ONBOARDING_AWAITING_CONNECTOR',
        message: 'ONBOARDING_AWAITING_CONNECTOR',
        pendingConnector: {
          connectorId: 'veriff_kyc',
          connectorName: 'kyc_step',
          connectorOrder: 1,
        },
      });
      expect(JSON.stringify((error as ConflictException).getResponse())).not.toContain('session-1');
      expect(harness.workflow.evaluate).not.toHaveBeenCalled();
      expect(harness.repository.saveLocked).not.toHaveBeenCalled();
      expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
        operation: 'submit',
        outcome: 'awaiting_connector',
        resourceId: 'onboarding-id',
      });
      expect(isAuditRecorded(error)).toBe(true);
      expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    });

    it('lets a continuation for the parked attempt through', async () => {
      const onboarding = createOnboarding({ pendingConnector: park });
      const harness = createHarness({ onboarding });
      const resolvedResult = ConnectorExecutionResult.accepted();

      await harness.service.submit(
        'onboarding-id',
        { kycOutcome: 'verified' },
        {
          providerIdentity: 'veriff_kyc',
          origin: 'provider_callback',
          resolvedConnector: { connectorOrder: 1, result: resolvedResult, pendingConnector: park },
        },
      );

      expect(harness.workflow.evaluate).toHaveBeenCalledTimes(1);
      expect(harness.repository.saveLocked).toHaveBeenCalledTimes(1);
    });

    it('releases the park when the continuation is refused as invalid data, so the client can resubmit', async () => {
      const onboarding = createOnboarding({ pendingConnector: park, currentStep: 'verify_code' });
      const harness = createHarness({
        onboarding,
        workflowOverrides: {
          evaluate: jest
            .fn()
            .mockResolvedValue(
              WorkflowEvaluationResult.retryableInvalidData(
                { verificationCode: ['INVALID'] },
                'verify_code',
              ),
            ),
        },
      });

      const error: unknown = await harness.service
        .submit(
          'onboarding-id',
          { verificationCode: '000000' },
          {
            providerIdentity: 'veriff_kyc',
            origin: 'provider_callback',
            resolvedConnector: {
              connectorOrder: 1,
              result: ConnectorExecutionResult.invalidData({ verificationCode: ['INVALID'] }),
              pendingConnector: park,
            },
          },
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(onboarding.pendingConnector).toBeNull();
      // The refusing transaction rolled back; the release is the one write that lands.
      expect(harness.repository.saveLocked).toHaveBeenCalledTimes(1);
      expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
        operation: 'submit',
        outcome: 'retryable_invalid_data',
        resourceId: 'onboarding-id',
      });
    });

    it('leaves a park a newer attempt holds alone when an older continuation is refused as invalid data', async () => {
      const onboarding = createOnboarding({ pendingConnector: park });
      const harness = createHarness({
        onboarding,
        workflowOverrides: {
          evaluate: jest
            .fn()
            .mockResolvedValue(
              WorkflowEvaluationResult.retryableInvalidData({ code: ['INVALID'] }, 'verify_code'),
            ),
        },
      });
      const newerPark = { ...park, providerReference: 'session-2' };
      // Still the old park under the first lock, so the replay runs; a newer attempt by the second.
      (harness.repository.lockAndRefreshPreflight as jest.Mock)
        .mockImplementationOnce(async () => undefined)
        .mockImplementationOnce(async () => {
          onboarding.pendingConnector = newerPark;
        });

      await harness.service
        .submit(
          'onboarding-id',
          {},
          {
            providerIdentity: 'veriff_kyc',
            origin: 'provider_callback',
            resolvedConnector: {
              connectorOrder: 1,
              result: ConnectorExecutionResult.invalidData({ code: ['INVALID'] }),
              pendingConnector: park,
            },
          },
        )
        .catch(() => undefined);

      expect(onboarding.pendingConnector).toEqual(newerPark);
      expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    });

    it('drops a continuation for a park the locked row no longer holds, writing and notifying nothing', async () => {
      const onboarding = createOnboarding({ pendingConnector: park });
      const harness = createHarness({ onboarding });
      // The lock refresh is where the row's current park is read: by then a client submit has
      // opened a newer attempt.
      (harness.repository.lockAndRefreshPreflight as jest.Mock).mockImplementation(async () => {
        onboarding.pendingConnector = { ...park, providerReference: 'session-2' };
      });

      const error: unknown = await harness.service
        .submit(
          'onboarding-id',
          { kycOutcome: 'verified' },
          {
            providerIdentity: 'veriff_kyc',
            origin: 'provider_callback',
            resolvedConnector: {
              connectorOrder: 1,
              result: ConnectorExecutionResult.accepted(),
              pendingConnector: park,
            },
          },
        )
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(ConnectorCallbackSupersededError);
      expect(harness.workflow.evaluate).not.toHaveBeenCalled();
      expect(harness.repository.saveLocked).not.toHaveBeenCalled();
      expect(harness.auditService.log).not.toHaveBeenCalled();
      expect(harness.auditService.logRejectedAttempt).not.toHaveBeenCalled();
      expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
      expect(harness.onboardingWebhookService.notifyError).not.toHaveBeenCalled();
      expect(isAuditRecorded(error)).toBe(false);
    });

    it('skips the park comparison for a continuation that carries none', async () => {
      const onboarding = createOnboarding({ pendingConnector: park });
      const harness = createHarness({ onboarding });

      await harness.service.submit(
        'onboarding-id',
        { kycOutcome: 'verified' },
        {
          resolvedConnector: { connectorOrder: 1, result: ConnectorExecutionResult.accepted() },
        },
      );

      expect(harness.workflow.evaluate).toHaveBeenCalledTimes(1);
    });

    it('stamps a fresh park with the time it was written', async () => {
      jest.useFakeTimers({ now: new Date('2026-10-08T12:00:00.000Z') });
      const onboarding = createOnboarding();
      const harness = createHarness({
        onboarding,
        workflowOverrides: {
          evaluate: jest.fn().mockResolvedValue(
            WorkflowEvaluationResult.accepted({}, 'capture_alias', {
              context: {},
              status: 'awaiting_user',
              currentStep: 'capture_alias',
              completedAt: null,
              rejectionReason: null,
              scores: {},
              pendingConnector: {
                connectorName: 'kyc_step',
                connectorId: 'veriff_kyc',
                connectorOrder: 1,
                providerReference: 'session-1',
              },
            }),
          ),
        },
      });

      await harness.service.submit('onboarding-id', {});

      expect(onboarding.pendingConnector).toEqual({
        connectorName: 'kyc_step',
        connectorId: 'veriff_kyc',
        connectorOrder: 1,
        providerReference: 'session-1',
        parkedAt: '2026-10-08T12:00:00.000Z',
      });
      jest.useRealTimers();
    });

    it('keeps the original park time when a callback re-parks the step', async () => {
      const onboarding = createOnboarding({ pendingConnector: park });
      const harness = createHarness({
        onboarding,
        workflowOverrides: {
          evaluate: jest.fn().mockResolvedValue(
            WorkflowEvaluationResult.accepted({}, 'capture_alias', {
              context: {},
              status: 'awaiting_user',
              currentStep: 'capture_alias',
              completedAt: null,
              rejectionReason: null,
              scores: {},
              pendingConnector: park,
            }),
          ),
        },
      });

      await harness.service.submit(
        'onboarding-id',
        {},
        {
          providerIdentity: 'veriff_kyc',
          origin: 'provider_callback',
          resolvedConnector: {
            connectorOrder: 1,
            result: ConnectorExecutionResult.pending(park),
            pendingConnector: park,
          },
        },
      );

      expect(onboarding.pendingConnector?.parkedAt).toBe('2026-10-08T10:00:00.000Z');
    });
  });

  it('bubbles technical runtime mapping error and delegates notifyError', async () => {
    const onboarding = createOnboarding({ context: { email: 'person@example.com' } });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest
          .fn()
          .mockRejectedValue(
            new ConnectorPayloadFieldNotFoundError('acceptedTerms', 'mock_kyc_2', 'mock_kyc_2'),
          ),
      },
    });

    await expect(harness.service.submit('onboarding-id', { acceptedTerms: true })).rejects.toThrow(
      'Connector payload field not found in context: sourceField=acceptedTerms, type=mock_kyc_2, name=mock_kyc_2',
    );

    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      expect.any(ConnectorPayloadFieldNotFoundError),
      onboarding,
      harness.workflow,
    );
    expect(onboarding).toMatchObject({
      status: 'awaiting_user',
      currentStep: 'capture_alias',
      context: { email: 'person@example.com' },
      completedAt: null,
    });
  });

  it('persists a targeted manual review result and marks terminal completion', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockImplementation((input) =>
          WorkflowEvaluationResult.accepted({}, 'manual_review', {
            context: {
              ...(input.onboardingContext ?? {}),
              manualDecision: 'approved',
            },
            status: 'approved',
            currentStep: null,
            completedAt: new Date('2026-07-20T10:00:00.000Z'),
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          }),
        ),
      },
    });

    const result = await harness.service.manualReview(
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
      'manual.approve',
    );

    expect(result).toEqual({
      appliedStep: 'manual_review',
      status: 'approved',
      currentStep: null,
    });
    expect(harness.workflow.evaluateManual).toHaveBeenCalledWith(
      {
        currentStep: 'manual_review',
        submittedData: {},
        onboardingContext: { existing: 'value' },
        onboardingScores: onboarding.scores,
        customerEssentials: null,
      },
      'manual.approve',
    );
    expect(harness.repository.findByIdInOrganization).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
    );
    expect(harness.repository.lockAndRefreshPreflight).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.auditService.log).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        action: 'onboarding.manual_review_decision',
        previousOnboarding: expect.objectContaining({
          status: 'awaiting_manual_review',
          currentStep: 'manual_review',
        }),
        newOnboarding: {
          id: onboarding.id,
          workflowId: onboarding.getWorkflowKey(),
          workflowVersion: onboarding.getWorkflowVersionNumber(),
          status: onboarding.status,
          currentStep: onboarding.currentStep,
          scores: onboarding.scores,
        },
        appliedStep: 'manual_review',
        manualTrigger: 'manual.approve',
      }),
    );
    expect(onboarding.status).toBe('approved');
    expect(onboarding.currentStep).toBeNull();
    expect(onboarding.context).toEqual({
      existing: 'value',
      manualDecision: 'approved',
    });
    expect(onboarding.completedAt).toEqual(new Date('2026-07-20T10:00:00.000Z'));
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledTimes(1);
    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'transaction:resolved',
      'notify:called',
    ]);
  });

  it('does not notify on manual review when transaction rolls back', async () => {
    const rollbackError = new Error('manual review rollback');
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(
          WorkflowEvaluationResult.accepted({}, 'manual_review', {
            context: { existing: 'value', manualDecision: 'approved' },
            status: 'approved',
            currentStep: null,
            completedAt: new Date('2026-07-20T10:00:00.000Z'),
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          }),
        ),
      },
    });
    (harness.repository.saveLocked as jest.Mock).mockRejectedValueOnce(rollbackError);

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve'),
    ).rejects.toBe(rollbackError);

    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      rollbackError,
      onboarding,
      harness.workflow,
    );
  });

  it('persists a targeted terminal manual invalid result and applies state updates', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(
          WorkflowEvaluationResult.accepted({}, 'manual_review', {
            context: {
              existing: 'value',
              manualDecision: 'invalid',
            },
            status: 'invalid',
            currentStep: null,
            completedAt: new Date('2026-07-20T11:00:00.000Z'),
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          }),
        ),
      },
    });

    const result = await harness.service.manualReview(
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
      'manual.invalid',
    );

    expect(result).toEqual({
      appliedStep: 'manual_review',
      status: 'invalid',
      currentStep: null,
    });
    expect(onboarding.status).toBe('invalid');
    expect(onboarding.currentStep).toBeNull();
    expect(onboarding.context).toEqual({
      existing: 'value',
      manualDecision: 'invalid',
    });
    expect(onboarding.completedAt).toEqual(new Date('2026-07-20T11:00:00.000Z'));
    expect(onboarding.rejectionReason).toBeNull();
    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
  });

  it('still applies and notifies a valid manual result even when it looks recursive', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(
          WorkflowEvaluationResult.accepted(
            {},
            'manual_review',
            {
              context: {
                existing: 'value',
                manualDecision: 'returned',
              },
              status: 'awaiting_manual_review',
              currentStep: 'manual_review',
              completedAt: null,
              rejectionReason: null,
              scores: {},
              pendingConnector: null,
            },
            { status: 'manual.invalid', target: 'manual_review' },
          ),
        ),
      },
    });

    const result = await harness.service.manualReview(
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
      'manual.invalid',
    );

    expect(result).toEqual({
      appliedStep: 'manual_review',
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
    });
    expect(onboarding.context).toEqual({
      existing: 'value',
      manualDecision: 'returned',
    });
    expect(onboarding.rejectionReason).toBeNull();
    expect(harness.repository.saveLocked).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.onboardingWebhookService.notify).toHaveBeenCalledWith(
      expect.objectContaining({ id: onboarding.id }),
      harness.workflow,
    );
  });

  it('returns the manual transition conflict without saving when no manual path is available', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest
          .fn()
          .mockReturnValue(WorkflowEvaluationResult.manualTransitionUnavailable()),
      },
    });

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.reject'),
    ).rejects.toMatchObject({
      response: {
        code: 'MANUAL_TRANSITION_NOT_AVAILABLE',
        message: 'MANUAL_TRANSITION_NOT_AVAILABLE',
      },
      status: 409,
    });

    expect(onboarding.status).toBe('awaiting_manual_review');
    expect(onboarding.currentStep).toBe('manual_review');
    expect(onboarding.context).toEqual({ existing: 'value' });
    expect(onboarding.completedAt).toBeNull();
    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
  });

  it('throws UnknownWorkflowEvaluationException for explicit unknown evaluation during manual review and delegates notifyError', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(WorkflowEvaluationResult.unknownEvaluation()),
      },
    });

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.reject'),
    ).rejects.toMatchObject({
      response: {
        code: 'UNKNOWN_WORKFLOW_EVALUATION',
        message: 'UNKNOWN_WORKFLOW_EVALUATION',
      },
      status: 409,
    });

    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.onboardingWebhookService.notify).not.toHaveBeenCalled();
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'manual_review',
      outcome: 'unknown_workflow_evaluation',
      resourceId: 'onboarding-id',
    });
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledTimes(1);
    expect(harness.onboardingWebhookService.notifyError).toHaveBeenCalledWith(
      expect.any(ConflictException),
      onboarding,
      harness.workflow,
    );
    expect(
      isAuditRecorded((harness.onboardingWebhookService.notifyError as jest.Mock).mock.calls[0][0]),
    ).toBe(true);
  });

  it('persists a rejected manual review outcome as a terminal state', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(
          WorkflowEvaluationResult.accepted({}, 'manual_review', {
            context: { existing: 'value' },
            status: 'rejected',
            currentStep: null,
            completedAt: new Date('2026-07-20T11:00:00.000Z'),
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          }),
        ),
      },
    });

    const result = await harness.service.manualReview(
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
      'manual.reject',
    );

    expect(result).toEqual({
      appliedStep: 'manual_review',
      status: 'rejected',
      currentStep: null,
    });
    expect(onboarding.status).toBe('rejected');
    expect(onboarding.currentStep).toBeNull();
    expect(onboarding.completedAt).toEqual(new Date('2026-07-20T11:00:00.000Z'));
    expect(onboarding.rejectionReason).toBeNull();
  });

  it('audits manual-review not-found as a rejected attempt and preserves the not-found domain response', async () => {
    const harness = createHarness();

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'missing', 'manual.approve'),
    ).rejects.toMatchObject({
      response: {
        code: 'ONBOARDING_NOT_FOUND',
        message: 'ONBOARDING_NOT_FOUND',
      },
      status: 404,
    });

    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'manual_review',
      outcome: 'onboarding_not_found',
      resourceId: 'missing',
    });

    const thrownError = await harness.service
      .manualReview(DEFAULT_ORGANIZATION_ID, 'missing', 'manual.approve')
      .catch((caught: unknown) => caught);
    expect(isAuditRecorded(thrownError)).toBe(true);
  });

  it('uses preflight onboarding and rejects completed onboardings before evaluation', async () => {
    const onboarding = createOnboarding({
      status: 'approved',
      currentStep: null,
      context: { existing: 'value' },
      completedAt: new Date('2026-07-16T12:00:00.000Z'),
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn(),
      },
    });

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve'),
    ).rejects.toMatchObject({
      response: {
        code: 'ONBOARDING_COMPLETED',
        message: 'ONBOARDING_COMPLETED',
      },
      status: 409,
    });

    expect(harness.transaction).toHaveBeenCalledTimes(1);
    expect(harness.repository.findByIdInOrganization).toHaveBeenCalledWith(
      manager,
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
    );
    expect(harness.repository.lockAndRefreshPreflight).toHaveBeenCalledWith(manager, onboarding);
    expect(harness.workflow.evaluateManual).not.toHaveBeenCalled();
    expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'manual_review',
      outcome: 'onboarding_completed',
      resourceId: 'onboarding-id',
    });
  });

  it('audits submit unknown evaluation as a rejected attempt', async () => {
    const onboarding = createOnboarding({
      context: { existing: 'value' },
      currentStep: 'verify_code',
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluate: jest.fn().mockResolvedValue(WorkflowEvaluationResult.unknownEvaluation()),
      },
    });

    await expect(
      harness.service.submit('onboarding-id', { verificationCode: '123456' }),
    ).rejects.toMatchObject({
      response: {
        code: 'UNKNOWN_WORKFLOW_EVALUATION',
        message: 'UNKNOWN_WORKFLOW_EVALUATION',
      },
      status: 409,
    });

    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'submit',
      outcome: 'unknown_workflow_evaluation',
      resourceId: 'onboarding-id',
    });
    expect(
      isAuditRecorded((harness.onboardingWebhookService.notifyError as jest.Mock).mock.calls[0][0]),
    ).toBe(true);
  });

  it('audits unavailable manual-review transition as a rejected attempt', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
      context: { existing: 'value' },
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest
          .fn()
          .mockReturnValue(WorkflowEvaluationResult.manualTransitionUnavailable()),
      },
    });

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.reject'),
    ).rejects.toMatchObject({
      response: {
        code: 'MANUAL_TRANSITION_NOT_AVAILABLE',
        message: 'MANUAL_TRANSITION_NOT_AVAILABLE',
      },
      status: 409,
    });

    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledTimes(1);
    expect(harness.auditService.logRejectedAttempt).toHaveBeenCalledWith(harness.dataSource, {
      operation: 'manual_review',
      outcome: 'transition_unavailable',
      resourceId: 'onboarding-id',
    });
    expect(
      isAuditRecorded((harness.onboardingWebhookService.notifyError as jest.Mock).mock.calls[0][0]),
    ).toBe(true);
  });

  it('leaves the lock-refresh-failure error unmarked so the global filter can record it', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_user',
      currentStep: 'capture_alias',
    });
    const harness = createHarness({ onboarding });
    const lockRefreshFailure = new Error('ONBOARDING_LOCK_REFRESH_FAILED');
    (harness.repository.lockAndRefreshPreflight as jest.Mock).mockRejectedValueOnce(
      lockRefreshFailure,
    );

    await expect(harness.service.submit('onboarding-id', {})).rejects.toBe(lockRefreshFailure);

    expect(harness.auditService.logRejectedAttempt).not.toHaveBeenCalled();
    expect(isAuditRecorded(lockRefreshFailure)).toBe(false);
  });

  it('propagates submit rejected-attempt audit failures', async () => {
    const harness = createHarness();
    const auditWriteFailure = new Error('isolated audit insert failed');
    (harness.auditService.logRejectedAttempt as jest.Mock).mockRejectedValueOnce(auditWriteFailure);

    await expect(harness.service.submit('missing', {})).rejects.toBe(auditWriteFailure);

    expect(harness.onboardingWebhookService.notifyError).not.toHaveBeenCalled();
  });

  it('propagates manual-review rejected-attempt audit failures', async () => {
    const onboarding = createOnboarding({
      status: 'awaiting_manual_review',
      currentStep: 'manual_review',
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(WorkflowEvaluationResult.unknownEvaluation()),
      },
    });
    const auditWriteFailure = new Error('manual rejected-attempt audit failed');
    (harness.auditService.logRejectedAttempt as jest.Mock).mockRejectedValueOnce(auditWriteFailure);

    await expect(
      harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve'),
    ).rejects.toBe(auditWriteFailure);

    expect(harness.onboardingWebhookService.notifyError).not.toHaveBeenCalled();
  });

  describe('the onboarding-scoped agreement routes', () => {
    it('reports every family the onboarding holds, with the status each pairing derives to', async () => {
      const onboarding = createOnboarding({ id: 'onboarding-1' });
      const harness = createHarness({
        onboarding,
        agreementSummaries: [
          createAgreementSummary({
            key: 'eu-b2c-privacy',
            type: 'privacy_notice',
            latestVersion: 1,
            acceptedVersion: 1,
            acceptedAt: new Date('2026-02-01T00:00:00.000Z'),
          }),
          createAgreementSummary({ key: 'eu-b2c-terms', latestVersion: 3, acceptedVersion: 1 }),
          createAgreementSummary({ key: 'eu-b2c-marketing', latestVersion: 2 }),
        ],
      });

      await expect(
        harness.service.listAgreements(DEFAULT_ORGANIZATION_ID, 'onboarding-1'),
      ).resolves.toEqual({
        onboardingId: 'onboarding-1',
        items: [
          expect.objectContaining({
            key: 'eu-b2c-privacy',
            type: 'privacy_notice',
            latestVersion: 1,
            acceptedVersion: 1,
            acceptedAt: '2026-02-01T00:00:00.000Z',
            status: 'current',
          }),
          expect.objectContaining({
            key: 'eu-b2c-terms',
            latestVersion: 3,
            acceptedVersion: 1,
            acceptedAt: null,
            status: 'outdated',
          }),
          expect.objectContaining({
            key: 'eu-b2c-marketing',
            latestVersion: 2,
            acceptedVersion: null,
            status: 'not_accepted',
          }),
        ],
      });
      expect(harness.onboardingAgreementsRepository.findSummaries).toHaveBeenCalledWith(
        manager,
        'onboarding-1',
      );
    });

    it('reports an onboarding holding no link at all as an empty list rather than a not-found', async () => {
      const harness = createHarness({ onboarding: createOnboarding({ id: 'onboarding-1' }) });

      await expect(
        harness.service.listAgreements(DEFAULT_ORGANIZATION_ID, 'onboarding-1'),
      ).resolves.toEqual({
        onboardingId: 'onboarding-1',
        items: [],
      });
    });

    it('reads an onboarding with no links at all as not accepted', async () => {
      const harness = createHarness();
      (harness.repository.findByIdInOrganization as jest.Mock).mockResolvedValue(
        createOnboarding({ id: 'onboarding-1' }),
      );

      await expect(
        harness.service.getForAdmin(DEFAULT_ORGANIZATION_ID, 'onboarding-1'),
      ).resolves.toMatchObject({
        agreementStatus: 'not_accepted',
      });
    });

    it('refuses to list the agreements of an onboarding that does not exist', async () => {
      const harness = createHarness();

      await expect(
        harness.service.listAgreements(DEFAULT_ORGANIZATION_ID, 'missing'),
      ).rejects.toThrow(NotFoundException);
      expect(harness.onboardingAgreementsRepository.findSummaries).not.toHaveBeenCalled();
    });
  });

  describe('the customer a workflow creates', () => {
    const declaration = { mode: 'creates', step: 'capture_alias' } as const;
    const PENDING_CONNECTOR = { connectorName: 'kyc', connectorId: 'kyc-1', connectorOrder: 0 };
    const acceptedAt = (step: string) =>
      WorkflowEvaluationResult.accepted(
        {},
        step,
        {
          context: {},
          status: 'awaiting_user',
          currentStep: 'confirm_identity',
          completedAt: null,
          rejectionReason: null,
          scores: {},
          pendingConnector: null,
        },
        { status: 'success', target: 'confirm_identity' },
      );
    const createSubmitHarness = (step: string, onboardingOverrides = {}) => {
      const onboarding = createOnboarding({
        customerExternalId: 'crm-1',
        ...onboardingOverrides,
      });
      const harness = createHarness({
        onboarding,
        workflowOverrides: {
          findCustomerDeclaration: jest.fn().mockReturnValue(declaration),
          evaluate: jest.fn().mockResolvedValue(acceptedAt(step)),
        },
      });

      return { onboarding, harness };
    };

    it('refuses a start that carries a customerId, before any lookup or write', async () => {
      const harness = createHarness();

      await expect(
        harness.service.start(
          {
            workflowId: 'w',
            customerId: '01912345-6789-7abc-8def-0123456789cc',
            customerExternalId: 'crm-1',
          },
          null,
        ),
      ).rejects.toBeInstanceOf(CustomerIdNotAcceptedException);

      expect(harness.customersRepository.findByExternalId).not.toHaveBeenCalled();
      expect(harness.repository.createInitial).not.toHaveBeenCalled();
    });

    describe('the customer modes at start', () => {
      const EXISTING_ID = '01912345-6789-7abc-8def-0123456789cc';
      const modes = {
        creates: { mode: 'creates', step: 'capture_alias' },
        either: { mode: 'either', step: 'capture_alias' },
        requiresExisting: { mode: 'requires-existing' },
        none: undefined,
      } as const;
      const startHarness = (declarationValue: unknown) => {
        const harness = createHarness({
          workflowOverrides: {
            findCustomerDeclaration: jest.fn().mockReturnValue(declarationValue),
          },
        });
        (harness.repository.createInitial as jest.Mock).mockImplementation(
          async (_tx, data) => data,
        );
        (harness.customersRepository.findById as jest.Mock).mockResolvedValue({
          id: EXISTING_ID,
          externalId: 'linked-ref',
        });

        return harness;
      };

      it.each([['creates'], ['none']] as const)(
        'refuses a customerId for mode %s, before any lookup or write',
        async (mode) => {
          const harness = startHarness(modes[mode]);

          await expect(
            harness.service.start({ workflowId: 'w', customerId: EXISTING_ID }, null),
          ).rejects.toBeInstanceOf(CustomerIdNotAcceptedException);

          expect(harness.customersRepository.findById).not.toHaveBeenCalled();
          expect(harness.repository.createInitial).not.toHaveBeenCalled();
        },
      );

      it.each([['either'], ['requiresExisting']] as const)(
        'links the customer and copies its externalId for mode %s',
        async (mode) => {
          const harness = startHarness(modes[mode]);

          await harness.service.start({ workflowId: 'w', customerId: EXISTING_ID }, null);

          expect(harness.customersRepository.findById).toHaveBeenCalledWith(
            manager,
            DEFAULT_ORGANIZATION_ID,
            EXISTING_ID,
            'pessimistic_read',
          );
          expect(harness.repository.createInitial).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({
              customerId: EXISTING_ID,
              customerExternalId: 'linked-ref',
            }),
          );
          expect(harness.customersRepository.create).not.toHaveBeenCalled();
        },
      );

      it.each([['either'], ['requiresExisting']] as const)(
        'refuses an externalId beside a customerId for mode %s',
        async (mode) => {
          const harness = startHarness(modes[mode]);

          await expect(
            harness.service.start(
              {
                workflowId: 'w',
                customerId: EXISTING_ID,
                customerExternalId: 'crm-1',
              },
              null,
            ),
          ).rejects.toBeInstanceOf(CustomerExternalIdNotAcceptedException);

          expect(harness.customersRepository.findById).not.toHaveBeenCalled();
          expect(harness.repository.createInitial).not.toHaveBeenCalled();
        },
      );

      it.each([['either'], ['requiresExisting']] as const)(
        'answers not found for an id that is no customer of the organization, mode %s',
        async (mode) => {
          const harness = startHarness(modes[mode]);
          (harness.customersRepository.findById as jest.Mock).mockResolvedValue(null);

          await expect(
            harness.service.start({ workflowId: 'w', customerId: EXISTING_ID }, null),
          ).rejects.toBeInstanceOf(CustomerNotFoundException);

          expect(harness.repository.createInitial).not.toHaveBeenCalled();
        },
      );

      it('refuses a start without a customerId when the workflow requires an existing customer', async () => {
        const harness = startHarness(modes.requiresExisting);

        await expect(harness.service.start({ workflowId: 'w' }, null)).rejects.toBeInstanceOf(
          CustomerIdRequiredException,
        );
        await expect(
          harness.service.start(
            {
              workflowId: 'w',
              customerId: null,
            } as unknown as CreateOnboardingDto,
            null,
          ),
        ).rejects.toBeInstanceOf(CustomerIdRequiredException);

        expect(harness.repository.createInitial).not.toHaveBeenCalled();
      });

      it.each([['creates'], ['either']] as const)(
        'starts without a customer and keeps the externalId for mode %s',
        async (mode) => {
          const harness = startHarness(modes[mode]);

          await harness.service.start({ workflowId: 'w', customerExternalId: 'crm-1' }, null);

          expect(harness.customersRepository.findById).not.toHaveBeenCalled();
          expect(harness.repository.createInitial).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({ customerId: null, customerExternalId: 'crm-1' }),
          );
        },
      );

      it('starts a workflow without a customer declaration as before', async () => {
        const harness = startHarness(modes.none);

        await harness.service.start({ workflowId: 'w' }, null);

        expect(harness.repository.createInitial).toHaveBeenCalledWith(
          manager,
          expect.objectContaining({ customerId: null, customerExternalId: null }),
        );
      });

      it('creates nothing at the step for an either onboarding linked at start', async () => {
        const onboarding = createOnboarding({
          customerId: EXISTING_ID,
          customerExternalId: 'linked-ref',
        });
        const harness = createHarness({
          onboarding,
          workflowOverrides: {
            findCustomerDeclaration: jest.fn().mockReturnValue(modes.either),
            evaluate: jest.fn().mockResolvedValue(
              WorkflowEvaluationResult.accepted(
                {},
                'capture_alias',
                {
                  context: {},
                  status: 'awaiting_user',
                  currentStep: 'confirm_identity',
                  completedAt: null,
                  rejectionReason: null,
                  scores: {},
                  pendingConnector: null,
                },
                { status: 'success', target: 'confirm_identity' },
              ),
            ),
          },
        });

        await harness.service.submit('onboarding-id', {});

        expect(harness.customersRepository.create).not.toHaveBeenCalled();
        expect(onboarding.customerId).toBe(EXISTING_ID);
      });

      it('creates nothing at any step for a requires-existing onboarding', async () => {
        const onboarding = createOnboarding({ customerId: EXISTING_ID });
        const harness = createHarness({
          onboarding,
          workflowOverrides: {
            findCustomerDeclaration: jest.fn().mockReturnValue(modes.requiresExisting),
          },
        });

        await harness.service.submit('onboarding-id', {});

        expect(harness.customersRepository.create).not.toHaveBeenCalled();
      });
    });

    it('refuses a customerExternalId for a workflow that declares no customer', async () => {
      const harness = createHarness();

      await expect(
        harness.service.start({ workflowId: 'w', customerExternalId: 'crm-1' }, null),
      ).rejects.toBeInstanceOf(CustomerExternalIdNotAcceptedException);

      expect(harness.repository.createInitial).not.toHaveBeenCalled();
    });

    it('refuses a customerExternalId a customer of the default organization already holds', async () => {
      const harness = createHarness({
        workflowOverrides: { findCustomerDeclaration: jest.fn().mockReturnValue(declaration) },
      });
      (harness.customersRepository.isExternalIdClaimed as jest.Mock).mockResolvedValue(true);

      await expect(
        harness.service.start({ workflowId: 'w', customerExternalId: 'crm-1' }, null),
      ).rejects.toBeInstanceOf(CustomerExternalIdTakenException);

      expect(harness.customersRepository.isExternalIdClaimed).toHaveBeenCalledWith(
        manager,
        DEFAULT_ORGANIZATION_ID,
        'crm-1',
      );
      expect(harness.repository.createInitial).not.toHaveBeenCalled();
    });

    it('refuses a customerExternalId an unfinished onboarding without a customer already holds', async () => {
      const harness = createHarness({
        workflowOverrides: { findCustomerDeclaration: jest.fn().mockReturnValue(declaration) },
      });
      (harness.customersRepository.isExternalIdClaimed as jest.Mock).mockResolvedValue(true);

      await expect(
        harness.service.start({ workflowId: 'w', customerExternalId: 'crm-1' }, null),
      ).rejects.toBeInstanceOf(CustomerExternalIdTakenException);

      expect(harness.customersRepository.isExternalIdClaimed).toHaveBeenCalledWith(
        manager,
        DEFAULT_ORGANIZATION_ID,
        'crm-1',
      );
      expect(harness.repository.createInitial).not.toHaveBeenCalled();
    });

    it('treats a null customerExternalId and a null customerId as absent', async () => {
      const harness = createHarness();
      (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

      await harness.service.start(
        {
          workflowId: 'w',
          customerExternalId: null,
          customerId: null,
        } as unknown as CreateOnboardingDto,
        null,
      );

      expect(harness.customersRepository.isExternalIdClaimed).not.toHaveBeenCalled();
      expect(harness.repository.createInitial).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ customerExternalId: null }),
      );
    });

    it('stores the customerExternalId on the onboarding at start', async () => {
      const harness = createHarness({
        workflowOverrides: { findCustomerDeclaration: jest.fn().mockReturnValue(declaration) },
      });
      (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

      await harness.service.start({ workflowId: 'w', customerExternalId: 'crm-1' }, null);

      expect(harness.repository.createInitial).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ customerExternalId: 'crm-1' }),
      );
    });

    it('takes the external id lock before checking for a holder, then creates the onboarding', async () => {
      const harness = createHarness({
        workflowOverrides: { findCustomerDeclaration: jest.fn().mockReturnValue(declaration) },
      });
      const order: string[] = [];
      (harness.customersRepository.lockExternalId as jest.Mock).mockImplementation(async () => {
        order.push('lock');
      });
      (harness.customersRepository.isExternalIdClaimed as jest.Mock).mockImplementation(
        async () => {
          order.push('checkClaimed');
          return false;
        },
      );
      (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => {
        order.push('createInitial');
        return data;
      });

      await harness.service.start({ workflowId: 'w', customerExternalId: 'crm-1' }, null);

      expect(order).toEqual(['lock', 'checkClaimed', 'createInitial']);
      expect(harness.customersRepository.lockExternalId).toHaveBeenCalledWith(
        manager,
        DEFAULT_ORGANIZATION_ID,
        'crm-1',
      );
    });

    it('takes the customer verification lock on submit when the onboarding has a customer', async () => {
      const { harness } = createSubmitHarness('capture_alias', { customerId: 'customer-1' });

      await harness.service.submit('onboarding-id', { alias: 'a' });

      expect(harness.customersRepository.lockCustomerVerification).toHaveBeenCalledWith(
        manager,
        'customer-1',
      );
    });

    it('takes no customer verification lock on submit when the onboarding has no customer', async () => {
      const { harness } = createSubmitHarness('capture_alias', { customerId: null });

      await harness.service.submit('onboarding-id', { alias: 'a' });

      expect(harness.customersRepository.lockCustomerVerification).not.toHaveBeenCalled();
    });

    it('takes no lock when a start carries no external id', async () => {
      const harness = createHarness();
      (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

      await harness.service.start({ workflowId: 'w' }, null);

      expect(harness.customersRepository.lockExternalId).not.toHaveBeenCalled();
    });

    it('takes the same lock, for the same key, before it creates the customer at the step', async () => {
      const { harness } = createSubmitHarness('capture_alias', { organizationId: 'org_other' });
      const order: string[] = [];
      (harness.customersRepository.lockExternalId as jest.Mock).mockImplementation(async () => {
        order.push('lock');
      });
      (harness.customersRepository.create as jest.Mock).mockImplementation(async () => {
        order.push('create');
        return { id: CREATED_CUSTOMER_ID };
      });

      await harness.service.submit('onboarding-id', {});

      expect(order).toEqual(['lock', 'create']);
      expect(harness.customersRepository.lockExternalId).toHaveBeenCalledWith(
        manager,
        'org_other',
        'crm-1',
      );
    });

    it('takes no lock when the onboarding carries no external id', async () => {
      const { harness } = createSubmitHarness('capture_alias', { customerExternalId: null });

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.lockExternalId).not.toHaveBeenCalled();
      expect(harness.customersRepository.create).toHaveBeenCalledTimes(1);
    });

    describe('customer data deliveries', () => {
      const deliveredAt = new Date('2026-07-20T10:00:00.000Z');
      const delivery = { connectorName: 'crm', connectorId: 'http_customer_data', deliveredAt };
      const nextState = {
        context: {},
        status: 'approved' as const,
        currentStep: null,
        completedAt: deliveredAt,
        rejectionReason: null,
        scores: {},
        pendingConnector: null,
      };
      const createSubmitHarness = (
        evaluation: WorkflowEvaluationResult,
        customerId: string | null,
      ) => {
        const onboarding = createOnboarding({ customerId, currentStep: 'send_customer_data' });
        const harness = createHarness({
          onboarding,
          workflowOverrides: { evaluate: jest.fn().mockResolvedValue(evaluation) },
        });

        return { onboarding, harness };
      };

      it('writes a delivery row and an audit row per delivery with the submit manager', async () => {
        const { onboarding, harness } = createSubmitHarness(
          WorkflowEvaluationResult.accepted({}, 'send_customer_data', nextState, undefined, [
            delivery,
          ]),
          'customer-1',
        );

        await harness.service.submit('onboarding-id', {});

        expect(harness.customerDataDeliveriesRepository.create).toHaveBeenCalledTimes(1);
        expect(harness.customerDataDeliveriesRepository.create).toHaveBeenCalledWith(manager, {
          onboardingId: onboarding.id,
          customerId: 'customer-1',
          organizationId: onboarding.organizationId,
          stepName: 'send_customer_data',
          connectorId: 'http_customer_data',
          connectorName: 'crm',
          deliveredAt,
          localRecord: 'full',
        });
        expect(harness.auditService.logCustomerDataDelivered).toHaveBeenCalledTimes(1);
        expect(harness.auditService.logCustomerDataDelivered).toHaveBeenCalledWith(manager, {
          resourceId: onboarding.id,
          metadata: {
            stepName: 'send_customer_data',
            connectorId: 'http_customer_data',
            connectorName: 'crm',
            localRecord: 'full',
          },
        });
      });

      describe('the local record choice frozen at send', () => {
        const run = async (
          stepChoice: 'full' | 'essentials' | null,
          org: 'full' | 'essentials',
        ) => {
          const onboarding = createOnboarding({
            customerId: 'customer-1',
            currentStep: 'send_customer_data',
          });
          const harness = createHarness({
            onboarding,
            organizationLocalRecord: org,
            workflowOverrides: {
              findStepLocalRecord: jest.fn().mockReturnValue(stepChoice),
              evaluate: jest
                .fn()
                .mockResolvedValue(
                  WorkflowEvaluationResult.accepted(
                    {},
                    'send_customer_data',
                    nextState,
                    undefined,
                    [delivery],
                  ),
                ),
            },
          });

          await harness.service.submit('onboarding-id', {});

          return harness;
        };

        it('stores essentials when the step says essentials and the organization says full', async () => {
          const harness = await run('essentials', 'full');

          expect(harness.customerDataDeliveriesRepository.create).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({ localRecord: 'essentials' }),
          );
          expect(harness.auditService.logCustomerDataDelivered).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({
              metadata: expect.objectContaining({ localRecord: 'essentials' }),
            }),
          );
        });

        it('stores essentials when the step is unset and the organization says essentials', async () => {
          const harness = await run(null, 'essentials');

          expect(harness.customerDataDeliveriesRepository.create).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({ localRecord: 'essentials' }),
          );
        });

        it('stores full when the step is unset and the organization setting is full', async () => {
          const harness = await run(null, 'full');

          expect(harness.organizationSettingsService.getLocalRecord).toHaveBeenCalledWith(
            manager,
            'org_default',
          );
          expect(harness.customerDataDeliveriesRepository.create).toHaveBeenCalledWith(
            manager,
            expect.objectContaining({ localRecord: 'full' }),
          );
        });
      });

      describe('kept data', () => {
        const kept = (keptData?: Record<string, unknown>) => ({ ...delivery, keptData });
        const run = async (
          deliveries: (typeof delivery)[],
          current: Record<string, unknown> | null,
        ) => {
          const { harness } = createSubmitHarness(
            WorkflowEvaluationResult.accepted(
              {},
              'send_customer_data',
              nextState,
              undefined,
              deliveries,
            ),
            'customer-1',
          );
          harness.customersRepository.findById.mockResolvedValue({
            keptData: current,
          } as never);

          await harness.service.submit('onboarding-id', {});

          return harness;
        };

        it('overwrites mapped keys, keeps unmapped ones and writes an explicit null', async () => {
          const harness = await run([kept({ email: 'new@example.com', nickname: null })], {
            email: 'old@example.com',
            nickname: 'jj',
            plan: 'pro',
            phone: '1',
          });

          expect(harness.customersRepository.setKeptData).toHaveBeenCalledTimes(1);
          expect(harness.customersRepository.setKeptData).toHaveBeenCalledWith(
            manager,
            'customer-1',
            { email: 'new@example.com', nickname: null, plan: 'pro', phone: '1' },
            expect.any(Date),
          );
        });

        it('starts from an empty record and merges several deliveries in order with one write', async () => {
          const harness = await run([kept({ a: 1, b: 1 }), delivery, kept({ b: 2 })], null);

          expect(harness.customersRepository.findById).toHaveBeenCalledTimes(1);
          expect(harness.customersRepository.setKeptData).toHaveBeenCalledTimes(1);
          expect(harness.customersRepository.setKeptData).toHaveBeenCalledWith(
            manager,
            'customer-1',
            { a: 1, b: 2 },
            expect.any(Date),
          );
        });

        it('takes the advisory lock before the row lock', async () => {
          const harness = await run([kept({ a: 1 })], null);
          const { lockCustomerVerification, findById } = harness.customersRepository;

          expect(lockCustomerVerification).toHaveBeenCalledWith(manager, 'customer-1');
          expect(findById).toHaveBeenCalledWith(
            manager,
            expect.any(String),
            'customer-1',
            'pessimistic_write',
          );
          expect(lockCustomerVerification.mock.invocationCallOrder[0]).toBeLessThan(
            findById.mock.invocationCallOrder[0],
          );
        });

        it('refuses to write when the locked read finds no customer', async () => {
          const { harness } = createSubmitHarness(
            WorkflowEvaluationResult.accepted({}, 'send_customer_data', nextState, undefined, [
              kept({ a: 1 }),
            ]),
            'customer-1',
          );
          harness.customersRepository.findById.mockResolvedValue(null);

          await expect(harness.service.submit('onboarding-id', {})).rejects.toThrow(
            'which its organization does not hold',
          );
          expect(harness.customersRepository.setKeptData).not.toHaveBeenCalled();
        });

        it('does not touch the customer when no delivery carries kept data', async () => {
          const harness = await run([delivery], { a: 1 });

          expect(harness.customersRepository.findById).not.toHaveBeenCalled();
          expect(harness.customersRepository.setKeptData).not.toHaveBeenCalled();
        });
      });

      it('writes nothing when the step parks', async () => {
        const { harness } = createSubmitHarness(
          WorkflowEvaluationResult.parkedAsyncCallback({}, 'send_customer_data', nextState, {
            connectorName: 'crm',
            connectorId: 'http_customer_data',
            connectorOrder: 1,
          }),
          'customer-1',
        );

        await harness.service.submit('onboarding-id', {});

        expect(harness.customerDataDeliveriesRepository.create).not.toHaveBeenCalled();
        expect(harness.auditService.logCustomerDataDelivered).not.toHaveBeenCalled();
      });

      it('rejects with the exception unchanged and writes nothing when the delivery fails', async () => {
        const failure = new CustomerDataDeliveryFailedException('status', 500);
        const { harness } = createSubmitHarness(
          WorkflowEvaluationResult.accepted({}, 'send_customer_data', nextState),
          'customer-1',
        );
        (harness.workflow.evaluate as jest.Mock).mockRejectedValue(failure);

        await expect(harness.service.submit('onboarding-id', {})).rejects.toBe(failure);

        expect(harness.customerDataDeliveriesRepository.create).not.toHaveBeenCalled();
        expect(harness.auditService.logCustomerDataDelivered).not.toHaveBeenCalled();
      });

      it('fails loudly when a delivery arrives for an onboarding without a customer', async () => {
        const { harness } = createSubmitHarness(
          WorkflowEvaluationResult.accepted({}, 'send_customer_data', nextState, undefined, [
            delivery,
          ]),
          null,
        );

        await expect(harness.service.submit('onboarding-id', {})).rejects.toThrow(
          'delivered customer data without a customer',
        );
        expect(harness.customerDataDeliveriesRepository.create).not.toHaveBeenCalled();
      });
    });

    describe('manual review', () => {
      const manualAccepted = (step: string) =>
        WorkflowEvaluationResult.accepted(
          {},
          step,
          {
            context: {},
            status: 'approved',
            currentStep: null,
            completedAt: new Date('2026-07-20T10:00:00.000Z'),
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          },
          { status: 'manual.approve', target: 'done' },
        );
      const createReviewHarness = (step: string, onboardingOverrides = {}) => {
        const onboarding = createOnboarding({
          status: 'awaiting_manual_review',
          currentStep: step,
          customerExternalId: 'crm-1',
          ...onboardingOverrides,
        });
        const harness = createHarness({
          onboarding,
          workflowOverrides: {
            findCustomerDeclaration: jest.fn().mockReturnValue(declaration),
            evaluateManual: jest.fn().mockReturnValue(manualAccepted(step)),
          },
        });

        return { onboarding, harness };
      };

      it('creates the declared customer when the review approves the declared step', async () => {
        const { onboarding, harness } = createReviewHarness('capture_alias', {
          organizationId: 'org_other',
        });
        const order: string[] = [];
        (harness.customersRepository.lockExternalId as jest.Mock).mockImplementation(async () => {
          order.push('lock');
        });
        (harness.customersRepository.create as jest.Mock).mockImplementation(async () => {
          order.push('create');
          return { id: CREATED_CUSTOMER_ID };
        });
        (harness.repository.saveLocked as jest.Mock).mockImplementation(async (_tx, entity) => {
          order.push(`save:${entity.customerId}`);
          return entity;
        });

        await harness.service.manualReview(
          DEFAULT_ORGANIZATION_ID,
          'onboarding-id',
          'manual.approve',
        );

        expect(harness.customersRepository.create).toHaveBeenCalledTimes(1);
        expect(harness.customersRepository.create).toHaveBeenCalledWith(manager, {
          organizationId: 'org_other',
          externalId: 'crm-1',
        });
        expect(onboarding.customerId).toBe(CREATED_CUSTOMER_ID);
        expect(order).toEqual(['lock', 'create', `save:${CREATED_CUSTOMER_ID}`]);
      });

      it('creates nothing when the review approves another step', async () => {
        const { onboarding, harness } = createReviewHarness('collect_profile');

        await harness.service.manualReview(
          DEFAULT_ORGANIZATION_ID,
          'onboarding-id',
          'manual.approve',
        );

        expect(harness.customersRepository.create).not.toHaveBeenCalled();
        expect(onboarding.customerId).toBeNull();
      });

      it('creates nothing when the onboarding already holds its customer', async () => {
        const { harness } = createReviewHarness('capture_alias', {
          customerId: CREATED_CUSTOMER_ID,
        });

        await harness.service.manualReview(
          DEFAULT_ORGANIZATION_ID,
          'onboarding-id',
          'manual.approve',
        );

        expect(harness.customersRepository.create).not.toHaveBeenCalled();
      });

      it.each(['manual.reject', 'manual.invalid'] as const)(
        'creates nothing when the review answers %s at the declared step',
        async (trigger) => {
          const { onboarding, harness } = createReviewHarness('capture_alias');

          await harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', trigger);

          expect(harness.customersRepository.create).not.toHaveBeenCalled();
          expect(harness.customersRepository.lockExternalId).not.toHaveBeenCalled();
          expect(onboarding.customerId).toBeNull();
        },
      );

      it('answers 409 and saves nothing when the external id is taken at the approval', async () => {
        const { harness } = createReviewHarness('capture_alias');
        (harness.customersRepository.create as jest.Mock).mockRejectedValue(
          new CustomerExternalIdTakenError(),
        );

        await expect(
          harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve'),
        ).rejects.toBeInstanceOf(CustomerExternalIdTakenException);

        expect(harness.repository.saveLocked).not.toHaveBeenCalled();
      });
    });

    it('stores no external id and looks nothing up when a start carries none', async () => {
      const harness = createHarness();
      (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => data);

      await harness.service.start({ workflowId: 'w' }, null);

      expect(harness.customersRepository.findByExternalId).not.toHaveBeenCalled();
      expect(harness.repository.createInitial).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ customerExternalId: null }),
      );
    });

    it('creates the customer once at the declared step, in the onboarding organization, before saving', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias', {
        organizationId: 'org_other',
      });
      const order: string[] = [];
      (harness.customersRepository.create as jest.Mock).mockImplementation(async () => {
        order.push('create');
        return { id: CREATED_CUSTOMER_ID };
      });
      (harness.repository.saveLocked as jest.Mock).mockImplementation(async (_tx, entity) => {
        order.push(`save:${entity.customerId}`);
        return entity;
      });

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).toHaveBeenCalledTimes(1);
      expect(harness.customersRepository.create).toHaveBeenCalledWith(manager, {
        organizationId: 'org_other',
        externalId: 'crm-1',
      });
      expect(onboarding.customerId).toBe(CREATED_CUSTOMER_ID);
      expect(order).toEqual(['create', `save:${CREATED_CUSTOMER_ID}`]);
    });

    it('hands the onboarding customer to the evaluation', async () => {
      const { harness } = createSubmitHarness('capture_alias', {
        customerId: CREATED_CUSTOMER_ID,
      });

      await harness.service.submit('onboarding-id', {});

      expect(harness.workflow.evaluate).toHaveBeenCalledWith(
        expect.objectContaining({ customerId: CREATED_CUSTOMER_ID, customerExternalId: 'crm-1' }),
      );
    });

    it('does not create a second customer when the step is taken again', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias', {
        customerId: CREATED_CUSTOMER_ID,
      });

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).not.toHaveBeenCalled();
      expect(onboarding.customerId).toBe(CREATED_CUSTOMER_ID);
    });

    it('creates no customer at any other step', async () => {
      const { onboarding, harness } = createSubmitHarness('collect_profile');

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).not.toHaveBeenCalled();
      expect(onboarding.customerId).toBeNull();
    });

    it('creates no customer when the step parks on a connector', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.parkedAsyncCallback(
          {},
          'capture_alias',
          {
            context: {},
            status: 'awaiting_user',
            currentStep: 'capture_alias',
            completedAt: null,
            rejectionReason: null,
            scores: {},
            pendingConnector: PENDING_CONNECTOR,
          },
          PENDING_CONNECTOR,
        ),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).not.toHaveBeenCalled();
      expect(onboarding.customerId).toBeNull();
    });

    it('creates no customer when a connector rejects the step', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.rejected(
          {},
          'capture_alias',
          {
            context: {},
            status: 'rejected',
            currentStep: null,
            completedAt: new Date(),
            rejectionReason: 'CONNECTOR_REJECTED',
            scores: {},
            pendingConnector: null,
          },
          'CONNECTOR_REJECTED',
        ),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).not.toHaveBeenCalled();
      expect(onboarding.customerId).toBeNull();
    });

    it('creates no customer when the step ends invalid through a failure', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.terminalInvalid('UNKNOWN_STATE', {
          appliedStep: 'capture_alias',
          nextState: {
            context: {},
            status: 'invalid',
            currentStep: null,
            completedAt: new Date(),
            rejectionReason: null,
            scores: {},
            pendingConnector: null,
          },
        }),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).not.toHaveBeenCalled();
      expect(onboarding.customerId).toBeNull();
    });

    it('creates no customer when the workflow declares none', async () => {
      const harness = createHarness({ onboarding: createOnboarding() });

      await harness.service.submit('onboarding-id', {});

      expect(harness.customersRepository.create).not.toHaveBeenCalled();
    });

    it('answers 409 and saves nothing when the external id is taken between start and creation', async () => {
      const { harness } = createSubmitHarness('capture_alias');
      (harness.customersRepository.create as jest.Mock).mockRejectedValue(
        new CustomerExternalIdTakenError(),
      );

      await expect(harness.service.submit('onboarding-id', {})).rejects.toBeInstanceOf(
        CustomerExternalIdTakenException,
      );

      expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    });
  });

  describe('the business a workflow creates', () => {
    const declaration = { mode: 'creates', step: 'capture_alias' } as const;
    const PENDING_CONNECTOR = { connectorName: 'kyc', connectorId: 'kyc-1', connectorOrder: 0 };
    const nextState = (overrides = {}) => ({
      context: {},
      status: 'awaiting_user' as const,
      currentStep: 'confirm_identity',
      completedAt: null,
      rejectionReason: null,
      scores: {},
      pendingConnector: null,
      ...overrides,
    });
    const acceptedAt = (step: string) =>
      WorkflowEvaluationResult.accepted({}, step, nextState(), {
        status: 'success',
        target: 'confirm_identity',
      });
    const createSubmitHarness = (step: string, onboardingOverrides = {}) => {
      const onboarding = createOnboarding({ businessExternalId: 'biz-1', ...onboardingOverrides });
      const harness = createHarness({
        onboarding,
        workflowOverrides: {
          findBusinessDeclaration: jest.fn().mockReturnValue(declaration),
          evaluate: jest.fn().mockResolvedValue(acceptedAt(step)),
        },
      });

      return { onboarding, harness };
    };

    describe('at start', () => {
      const startHarness = (declarationValue: unknown) => {
        const harness = createHarness({
          workflowOverrides: {
            findBusinessDeclaration: jest.fn().mockReturnValue(declarationValue),
          },
        });
        (harness.repository.createInitial as jest.Mock).mockImplementation(
          async (_tx, data) => data,
        );

        return harness;
      };

      it('refuses a businessId, before any lookup or write', async () => {
        const harness = startHarness(declaration);

        await expect(
          harness.service.start(
            {
              workflowId: 'w',
              businessId: '01912345-6789-7abc-8def-0123456789ee',
            },
            null,
          ),
        ).rejects.toBeInstanceOf(BusinessIdNotAcceptedException);

        expect(harness.businessesRepository.isExternalIdClaimed).not.toHaveBeenCalled();
        expect(harness.repository.createInitial).not.toHaveBeenCalled();
      });

      it('refuses a businessExternalId for a workflow that declares no business', async () => {
        const harness = startHarness(undefined);

        await expect(
          harness.service.start({ workflowId: 'w', businessExternalId: 'biz-1' }, null),
        ).rejects.toBeInstanceOf(BusinessExternalIdNotAcceptedException);

        expect(harness.repository.createInitial).not.toHaveBeenCalled();
      });

      it('refuses a businessExternalId a business or an unfinished onboarding already holds', async () => {
        const harness = startHarness(declaration);
        (harness.businessesRepository.isExternalIdClaimed as jest.Mock).mockResolvedValue(true);

        await expect(
          harness.service.start({ workflowId: 'w', businessExternalId: 'biz-1' }, null),
        ).rejects.toBeInstanceOf(BusinessExternalIdTakenException);

        expect(harness.businessesRepository.isExternalIdClaimed).toHaveBeenCalledWith(
          manager,
          DEFAULT_ORGANIZATION_ID,
          'biz-1',
        );
        expect(harness.repository.createInitial).not.toHaveBeenCalled();
      });

      it('locks the id before checking it, then stores it on the onboarding', async () => {
        const harness = startHarness(declaration);
        const order: string[] = [];
        (harness.businessesRepository.lockExternalId as jest.Mock).mockImplementation(async () => {
          order.push('lock');
        });
        (harness.businessesRepository.isExternalIdClaimed as jest.Mock).mockImplementation(
          async () => {
            order.push('check');
            return false;
          },
        );
        (harness.repository.createInitial as jest.Mock).mockImplementation(async (_tx, data) => {
          order.push('create');
          return data;
        });

        await harness.service.start({ workflowId: 'w', businessExternalId: 'biz-1' }, null);

        expect(harness.businessesRepository.lockExternalId).toHaveBeenCalledWith(
          manager,
          DEFAULT_ORGANIZATION_ID,
          'biz-1',
        );
        expect(order).toEqual(['lock', 'check', 'create']);
        expect(harness.repository.createInitial).toHaveBeenCalledWith(
          manager,
          expect.objectContaining({ businessExternalId: 'biz-1' }),
        );
      });

      it('treats null keys as absent and takes no lock', async () => {
        const harness = startHarness(undefined);

        await harness.service.start(
          {
            workflowId: 'w',
            businessId: null,
            businessExternalId: null,
          } as unknown as CreateOnboardingDto,
          null,
        );

        expect(harness.businessesRepository.lockExternalId).not.toHaveBeenCalled();
        expect(harness.repository.createInitial).toHaveBeenCalledWith(
          manager,
          expect.objectContaining({ businessExternalId: null }),
        );
      });
    });

    it('creates the business once at the declared step, in the onboarding organization, before saving', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias', {
        organizationId: 'org_other',
      });
      const order: string[] = [];
      (harness.businessesRepository.lockExternalId as jest.Mock).mockImplementation(async () => {
        order.push('lock');
      });
      (harness.businessesRepository.create as jest.Mock).mockImplementation(async () => {
        order.push('create');
        return { id: CREATED_BUSINESS_ID };
      });
      (harness.repository.saveLocked as jest.Mock).mockImplementation(async (_tx, entity) => {
        order.push(`save:${entity.businessId}`);
        return entity;
      });

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).toHaveBeenCalledTimes(1);
      expect(harness.businessesRepository.create).toHaveBeenCalledWith(manager, {
        organizationId: 'org_other',
        externalId: 'biz-1',
      });
      expect(onboarding.businessId).toBe(CREATED_BUSINESS_ID);
      expect(order).toEqual(['lock', 'create', `save:${CREATED_BUSINESS_ID}`]);
    });

    it('creates a business without an external id and takes no lock', async () => {
      const { harness } = createSubmitHarness('capture_alias', { businessExternalId: null });

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.lockExternalId).not.toHaveBeenCalled();
      expect(harness.businessesRepository.create).toHaveBeenCalledWith(manager, {
        organizationId: DEFAULT_ORGANIZATION_ID,
        externalId: null,
      });
    });

    it('creates the business once when the step is taken again after a loop back', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');

      await harness.service.submit('onboarding-id', {});
      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).toHaveBeenCalledTimes(1);
      expect(onboarding.businessId).toBe(CREATED_BUSINESS_ID);
    });

    it('creates no business at any other step', async () => {
      const { onboarding, harness } = createSubmitHarness('collect_profile');

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).not.toHaveBeenCalled();
      expect(onboarding.businessId).toBeNull();
    });

    it('creates no business when the workflow declares none', async () => {
      const harness = createHarness({ onboarding: createOnboarding() });

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).not.toHaveBeenCalled();
    });

    it('creates no business when the step parks on a connector', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.parkedAsyncCallback(
          {},
          'capture_alias',
          nextState({ currentStep: 'capture_alias', pendingConnector: PENDING_CONNECTOR }),
          PENDING_CONNECTOR,
        ),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).not.toHaveBeenCalled();
      expect(onboarding.businessId).toBeNull();
    });

    it('creates no business when a connector rejects the step', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.rejected(
          {},
          'capture_alias',
          nextState({
            status: 'rejected',
            currentStep: null,
            completedAt: new Date(),
            rejectionReason: 'CONNECTOR_REJECTED',
          }),
          'CONNECTOR_REJECTED',
        ),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).not.toHaveBeenCalled();
      expect(onboarding.businessId).toBeNull();
    });

    it('creates no business when the step ends invalid through a failure', async () => {
      const { onboarding, harness } = createSubmitHarness('capture_alias');
      (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
        WorkflowEvaluationResult.terminalInvalid('UNKNOWN_STATE', {
          appliedStep: 'capture_alias',
          nextState: nextState({ status: 'invalid', currentStep: null, completedAt: new Date() }),
        }),
      );

      await harness.service.submit('onboarding-id', {});

      expect(harness.businessesRepository.create).not.toHaveBeenCalled();
      expect(onboarding.businessId).toBeNull();
    });

    it('answers 409 and saves nothing when the external id is taken between start and creation', async () => {
      const { harness } = createSubmitHarness('capture_alias');
      (harness.businessesRepository.create as jest.Mock).mockRejectedValue(
        new BusinessExternalIdTakenError(),
      );

      await expect(harness.service.submit('onboarding-id', {})).rejects.toBeInstanceOf(
        BusinessExternalIdTakenException,
      );

      expect(harness.repository.saveLocked).not.toHaveBeenCalled();
    });

    describe('manual review', () => {
      const manualAccepted = (step: string) =>
        WorkflowEvaluationResult.accepted(
          {},
          step,
          nextState({ status: 'approved', currentStep: null, completedAt: new Date() }),
          { status: 'manual.approve', target: 'done' },
        );
      const createReviewHarness = (step: string) => {
        const onboarding = createOnboarding({
          status: 'awaiting_manual_review',
          currentStep: step,
          businessExternalId: 'biz-1',
        });
        const harness = createHarness({
          onboarding,
          workflowOverrides: {
            findBusinessDeclaration: jest.fn().mockReturnValue(declaration),
            evaluateManual: jest.fn().mockReturnValue(manualAccepted(step)),
          },
        });

        return { onboarding, harness };
      };

      it('creates the declared business when the review approves the declared step', async () => {
        const { onboarding, harness } = createReviewHarness('capture_alias');

        await harness.service.manualReview(
          DEFAULT_ORGANIZATION_ID,
          'onboarding-id',
          'manual.approve',
        );

        expect(harness.businessesRepository.create).toHaveBeenCalledWith(manager, {
          organizationId: DEFAULT_ORGANIZATION_ID,
          externalId: 'biz-1',
        });
        expect(onboarding.businessId).toBe(CREATED_BUSINESS_ID);
      });

      it('creates nothing when the review approves another step', async () => {
        const { harness } = createReviewHarness('collect_profile');

        await harness.service.manualReview(
          DEFAULT_ORGANIZATION_ID,
          'onboarding-id',
          'manual.approve',
        );

        expect(harness.businessesRepository.create).not.toHaveBeenCalled();
      });

      it.each(['manual.reject', 'manual.invalid'] as const)(
        'creates nothing when the review answers %s at the declared step',
        async (trigger) => {
          const { onboarding, harness } = createReviewHarness('capture_alias');

          await harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', trigger);

          expect(harness.businessesRepository.create).not.toHaveBeenCalled();
          expect(onboarding.businessId).toBeNull();
        },
      );

      it('answers 409 and saves nothing when the external id is taken at the approval', async () => {
        const { harness } = createReviewHarness('capture_alias');
        (harness.businessesRepository.create as jest.Mock).mockRejectedValue(
          new BusinessExternalIdTakenError(),
        );

        await expect(
          harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve'),
        ).rejects.toBeInstanceOf(BusinessExternalIdTakenException);

        expect(harness.repository.saveLocked).not.toHaveBeenCalled();
      });
    });
  });
});

describe('recording the document expiry on the customer', () => {
  const CUSTOMER_ID = '01912345-6789-7abc-8def-0123456789c1';
  const expiry = { expiresAt: '2030-01-31' };
  const finishedState = {
    context: {},
    status: 'approved' as const,
    currentStep: null,
    completedAt: new Date('2026-07-20T10:00:00.000Z'),
    rejectionReason: null,
    scores: {},
    pendingConnector: null,
  };
  const runningState = { ...finishedState, status: 'awaiting_user' as const, completedAt: null };
  const accepted = (state: WorkflowNextState, documentExpiry: typeof expiry | null) =>
    WorkflowEvaluationResult.accepted({}, 'capture_alias', state, undefined, [], documentExpiry);

  it('hands the stored essentials to a manual decision, under the customer lock, and none without a customer', async () => {
    const manualOverrides = {
      evaluateManual: jest.fn().mockReturnValue(accepted(finishedState, null)),
    };
    const withCustomer = createHarness({
      onboarding: createOnboarding({ status: 'awaiting_manual_review', customerId: CUSTOMER_ID }),
      workflowOverrides: manualOverrides,
    });
    const essentials = { documentExpiry: expiry, acceptedAgreementKeys: ['terms'] };
    withCustomer.customersRepository.findEssentials.mockResolvedValue(essentials);

    await withCustomer.service.manualReview(
      DEFAULT_ORGANIZATION_ID,
      'onboarding-id',
      'manual.approve',
    );

    expect(withCustomer.customersRepository.lockCustomerVerification).toHaveBeenCalledWith(
      manager,
      CUSTOMER_ID,
    );
    expect(withCustomer.workflow.evaluateManual).toHaveBeenCalledWith(
      expect.objectContaining({ customerEssentials: essentials }),
      'manual.approve',
    );

    const without = createHarness({
      onboarding: createOnboarding({ status: 'awaiting_manual_review' }),
      workflowOverrides: {
        evaluateManual: jest.fn().mockReturnValue(accepted(finishedState, null)),
      },
    });

    await without.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve');

    expect(without.customersRepository.findEssentials).not.toHaveBeenCalled();
    expect(without.customersRepository.lockCustomerVerification).not.toHaveBeenCalled();
    expect(without.workflow.evaluateManual).toHaveBeenCalledWith(
      expect.objectContaining({ customerEssentials: null }),
      'manual.approve',
    );
  });

  it('hands the stored essentials to the evaluation and none without a customer', async () => {
    const withCustomer = createHarness({
      onboarding: createOnboarding({ customerId: CUSTOMER_ID }),
    });
    const essentials = { documentExpiry: expiry, acceptedAgreementKeys: ['terms'] };
    withCustomer.customersRepository.findEssentials.mockResolvedValue(essentials);

    await withCustomer.service.submit('onboarding-id', {});

    expect(withCustomer.customersRepository.findEssentials).toHaveBeenCalledWith(
      manager,
      CUSTOMER_ID,
    );
    expect(withCustomer.workflow.evaluate).toHaveBeenCalledWith(
      expect.objectContaining({ customerEssentials: essentials }),
    );

    const without = createHarness({ onboarding: createOnboarding() });

    await without.service.submit('onboarding-id', {});

    expect(without.customersRepository.findEssentials).not.toHaveBeenCalled();
    expect(without.workflow.evaluate).toHaveBeenCalledWith(
      expect.objectContaining({ customerEssentials: null }),
    );
  });

  it('holds the expiry on the onboarding while it runs and copies it once it finishes', async () => {
    const onboarding = createOnboarding({ customerId: CUSTOMER_ID });
    const harness = createHarness({ onboarding });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValueOnce(accepted(runningState, expiry));

    await harness.service.submit('onboarding-id', {});

    expect(onboarding.documentExpiry).toEqual(expiry);
    expect(harness.customersRepository.setDocumentExpiry).not.toHaveBeenCalled();

    (harness.workflow.evaluate as jest.Mock).mockResolvedValueOnce(accepted(finishedState, null));
    Object.assign(onboarding, { completedAt: null });

    await harness.service.submit('onboarding-id', {});

    expect(harness.customersRepository.setDocumentExpiry).toHaveBeenCalledWith(
      manager,
      CUSTOMER_ID,
      expiry,
    );
    expect(harness.auditService.logCustomerDocumentExpiryRecorded).toHaveBeenCalledWith(manager, {
      customerId: CUSTOMER_ID,
      metadata: { onboardingId: onboarding.id },
    });
  });

  it('copies before the drop, which stays the last write', async () => {
    const onboarding = createOnboarding({ customerId: CUSTOMER_ID });
    const harness = createHarness({ onboarding, localRecordDrops: true });
    harness.customersRepository.setDocumentExpiry.mockImplementation(async () => {
      harness.transactionOrder.push('customer:expiry');
    });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValue(accepted(finishedState, expiry));

    await harness.service.submit('onboarding-id', {});

    expect(harness.transactionOrder).toEqual([
      'transaction:start',
      'audit:write',
      'customer:expiry',
      'local_record:drop',
      'transaction:resolved',
      'local_record:erase',
      'notify:called',
    ]);
  });

  it('copies the expiry to a customer this very submit created', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        findCustomerDeclaration: jest
          .fn()
          .mockReturnValue({ step: 'capture_alias', mode: 'creates' }),
      },
    });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValue(accepted(finishedState, expiry));

    await harness.service.submit('onboarding-id', {});

    expect(harness.customersRepository.setDocumentExpiry).toHaveBeenCalledWith(
      manager,
      CREATED_CUSTOMER_ID,
      expiry,
    );
  });

  it('sets nothing when no verdict approved: a rejection carries no expiry', async () => {
    const onboarding = createOnboarding({ customerId: CUSTOMER_ID });
    const harness = createHarness({ onboarding });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValue(
      accepted({ ...finishedState, status: 'rejected' as const }, null),
    );

    await harness.service.submit('onboarding-id', {});

    expect(onboarding.documentExpiry).toBeNull();
    expect(harness.customersRepository.setDocumentExpiry).not.toHaveBeenCalled();
    expect(harness.auditService.logCustomerDocumentExpiryRecorded).not.toHaveBeenCalled();
  });

  it('lets a later approved verdict overwrite and a verdict without one keep the old value', async () => {
    const later = { expiresAt: '2032-06-30' };
    const onboarding = createOnboarding({ customerId: CUSTOMER_ID, documentExpiry: expiry });
    const harness = createHarness({ onboarding });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValueOnce(accepted(runningState, later));

    await harness.service.submit('onboarding-id', {});

    expect(onboarding.documentExpiry).toEqual(later);

    (harness.workflow.evaluate as jest.Mock).mockResolvedValueOnce(accepted(runningState, null));

    await harness.service.submit('onboarding-id', {});

    expect(onboarding.documentExpiry).toEqual(later);
  });

  it('writes nothing for an onboarding without a customer', async () => {
    const onboarding = createOnboarding();
    const harness = createHarness({ onboarding });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValue(accepted(finishedState, expiry));

    await harness.service.submit('onboarding-id', {});

    expect(harness.customersRepository.setDocumentExpiry).not.toHaveBeenCalled();
    expect(harness.auditService.logCustomerDocumentExpiryRecorded).not.toHaveBeenCalled();
  });

  it('copies the expiry an onboarding held when a manual review finishes it', async () => {
    const onboarding = createOnboarding({
      customerId: CUSTOMER_ID,
      currentStep: 'manual_review',
      documentExpiry: expiry,
    });
    const harness = createHarness({
      onboarding,
      workflowOverrides: {
        evaluateManual: jest
          .fn()
          .mockReturnValue(WorkflowEvaluationResult.accepted({}, 'manual_review', finishedState)),
      },
    });

    await harness.service.manualReview(DEFAULT_ORGANIZATION_ID, 'onboarding-id', 'manual.approve');

    expect(harness.customersRepository.lockCustomerVerification).toHaveBeenCalledWith(
      manager,
      CUSTOMER_ID,
    );
    expect(harness.customersRepository.setDocumentExpiry).toHaveBeenCalledWith(
      manager,
      CUSTOMER_ID,
      expiry,
    );
  });

  it('files the audit row with the onboarding id only', async () => {
    const onboarding = createOnboarding({ customerId: CUSTOMER_ID, documentExpiry: expiry });
    const harness = createHarness({ onboarding });
    (harness.workflow.evaluate as jest.Mock).mockResolvedValue(accepted(finishedState, null));

    await harness.service.submit('onboarding-id', {});

    const [, input] = (harness.auditService.logCustomerDocumentExpiryRecorded as jest.Mock).mock
      .calls[0];

    expect(Object.keys(input.metadata)).toEqual(['onboardingId']);
  });
});
