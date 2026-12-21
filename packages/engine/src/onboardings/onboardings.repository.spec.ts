import { EntityManager, In, Repository } from 'typeorm';
import { OnboardingAgreementStatusView } from './entity/onboarding-agreement-status.view';
import { OnboardingEntity } from './entity/onboarding.entity';
import { ListAdminOnboardingsQueryDto } from './dto/list-admin-onboardings.query.dto';
import { OnboardingsRepository } from './onboardings.repository';

const ORGANIZATION_ID = 'organization-1';

describe('OnboardingsRepository', () => {
  /** Every chaining method returns the builder itself, so a call chain reads back off one mock. */
  const createQueryBuilderMock = () => {
    const chainable = {
      innerJoin: jest.fn(),
      addSelect: jest.fn(),
      leftJoinAndMapOne: jest.fn(),
      where: jest.fn(),
      andWhere: jest.fn(),
      orderBy: jest.fn(),
      addOrderBy: jest.fn(),
      skip: jest.fn(),
      take: jest.fn(),
      limit: jest.fn(),
      select: jest.fn(),
      distinct: jest.fn(),
      clone: jest.fn(),
    };
    const queryBuilder = {
      ...chainable,
      getCount: jest.fn().mockResolvedValue(0),
      getMany: jest.fn().mockResolvedValue([]),
      getOne: jest.fn().mockResolvedValue(null),
      getRawMany: jest.fn().mockResolvedValue([]),
    };

    for (const method of Object.keys(chainable)) {
      (queryBuilder[method as keyof typeof chainable] as jest.Mock).mockReturnValue(queryBuilder);
    }

    return queryBuilder;
  };

  const createHarness = () => {
    const queryBuilder = createQueryBuilderMock();
    const repositoryMock = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      exists: jest.fn().mockResolvedValue(false),
      create: jest.fn(),
      save: jest.fn(),
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    } as unknown as Repository<OnboardingEntity>;
    const manager = {
      getRepository: jest.fn().mockReturnValue(repositoryMock),
    } as unknown as EntityManager;

    return { sut: new OnboardingsRepository(), manager, repositoryMock, queryBuilder };
  };

  const createQuery = (overrides: Partial<ListAdminOnboardingsQueryDto> = {}) =>
    Object.assign(new ListAdminOnboardingsQueryDto(), overrides);

  const findStatusFilter = (queryBuilder: ReturnType<typeof createQueryBuilderMock>) =>
    queryBuilder.andWhere.mock.calls.find(([condition]) =>
      String(condition).includes('agreementStatusView'),
    );

  describe('the derived agreement status', () => {
    it.each([['findById'], ['findForAdmin']])(
      'joins the status view into %s so a reader gets it without a second query',
      async (method) => {
        const harness = createHarness();

        if (method === 'findById') {
          await harness.sut.findById(harness.manager, 'onboarding-1');
        } else {
          await harness.sut.findForAdmin(harness.manager, ORGANIZATION_ID, createQuery());
        }

        expect(harness.queryBuilder.leftJoinAndMapOne).toHaveBeenCalledWith(
          'onboarding.agreementStatusView',
          OnboardingAgreementStatusView,
          'agreementStatusView',
          'agreementStatusView.onboardingId = onboarding.id',
        );
        expect(harness.queryBuilder.innerJoin).toHaveBeenCalledWith(
          'onboarding.workflowVersion',
          'workflowVersion',
        );
        expect(harness.queryBuilder.innerJoin).toHaveBeenCalledWith(
          'workflowVersion.workflow',
          'workflow',
        );
        // Named columns, never the relations whole: `workflow_versions.definition` is the entire
        // authored workflow document, and selecting it would carry one copy per listed row.
        expect(harness.queryBuilder.addSelect).toHaveBeenCalledWith([
          'workflowVersion.workflowVersionId',
          'workflowVersion.version',
          'workflow.workflowId',
          'workflow.key',
        ]);
      },
    );

    it('filters on a bound parameter, never on the value spliced into the condition', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ agreementStatus: 'outdated' }),
      );

      const statusFilter = findStatusFilter(harness.queryBuilder);

      expect(statusFilter).toBeDefined();
      expect(statusFilter![0]).not.toContain('outdated');
      expect(statusFilter![1]).toEqual({
        agreementStatus: 'outdated',
        notAcceptedAgreementStatus: 'not_accepted',
      });
    });

    it('coalesces the missing view row so an onboarding with no links still matches', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ agreementStatus: 'not_accepted' }),
      );

      expect(findStatusFilter(harness.queryBuilder)![0]).toContain('COALESCE');
    });

    it('leaves the filter off entirely when the query names no status', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ status: 'approved' }),
      );

      expect(findStatusFilter(harness.queryBuilder)).toBeUndefined();
    });
  });

  describe('findForAdmin customer filter', () => {
    const customerFilterCalls = (queryBuilder: ReturnType<typeof createQueryBuilderMock>) =>
      queryBuilder.andWhere.mock.calls.filter(([condition]) =>
        String(condition).includes('customerId'),
      );

    it('narrows to the customer with a bound parameter', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ customerId: 'customer-1' }),
      );

      expect(customerFilterCalls(harness.queryBuilder)).toEqual([
        ['onboarding.customerId = :customerId', { customerId: 'customer-1' }],
      ]);
    });

    it('leaves the filter off when the query names no customer', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ status: 'approved' }),
      );

      expect(customerFilterCalls(harness.queryBuilder)).toEqual([]);
    });
  });

  describe('the workflow filters', () => {
    const findAndWhere = (
      queryBuilder: ReturnType<typeof createQueryBuilderMock>,
      needle: string,
    ) => queryBuilder.andWhere.mock.calls.find(([condition]) => String(condition).includes(needle));

    it('filters on the joined workflow name for the workflowId query parameter', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ workflowId: 'passport-check' }),
      );

      const filter = findAndWhere(harness.queryBuilder, 'workflow.key');

      expect(filter).toBeDefined();
      expect(filter![1]).toEqual({ workflowId: 'passport-check' });
    });

    it('filters on the joined workflow version for the workflowVersion query parameter', async () => {
      const harness = createHarness();

      await harness.sut.findForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ workflowVersion: 7 }),
      );

      const filter = findAndWhere(harness.queryBuilder, 'workflowVersion.version');

      expect(filter).toBeDefined();
      expect(filter![1]).toEqual({ workflowVersion: 7 });
    });
  });

  describe('findAdminExportBatch', () => {
    const findCursor = (queryBuilder: ReturnType<typeof createQueryBuilderMock>) =>
      queryBuilder.andWhere.mock.calls.find(([condition]) => String(condition).includes(':lastId'));

    it('adds no cursor clause on the first batch', async () => {
      const harness = createHarness();

      await harness.sut.findAdminExportBatch(
        harness.manager,
        ORGANIZATION_ID,
        createQuery(),
        null,
        500,
      );

      expect(findCursor(harness.queryBuilder)).toBeUndefined();
      expect(harness.queryBuilder.limit).toHaveBeenCalledWith(500);
      expect(harness.queryBuilder.take).not.toHaveBeenCalled();
    });

    it('binds the last id as a keyset cursor when afterId is set', async () => {
      const harness = createHarness();

      await harness.sut.findAdminExportBatch(
        harness.manager,
        ORGANIZATION_ID,
        createQuery(),
        'onboarding-9',
        500,
      );

      const cursor = findCursor(harness.queryBuilder);

      expect(cursor![0]).not.toContain('onboarding-9');
      expect(cursor![1]).toEqual({ lastId: 'onboarding-9' });
    });

    it('applies the list filters and the list order', async () => {
      const harness = createHarness();

      await harness.sut.findAdminExportBatch(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ workflowId: 'passport-check', status: 'approved' }),
        null,
        500,
      );

      expect(harness.queryBuilder.andWhere).toHaveBeenCalledWith('workflow.key = :workflowId', {
        workflowId: 'passport-check',
      });
      expect(harness.queryBuilder.andWhere).toHaveBeenCalledWith('onboarding.status = :status', {
        status: 'approved',
      });
      expect(harness.queryBuilder.orderBy).toHaveBeenCalledWith('onboarding.createdAt', 'DESC');
      expect(harness.queryBuilder.addOrderBy).toHaveBeenCalledWith('onboarding.id', 'DESC');
    });

    it("reads the batch's agreement statuses by id instead of joining the view", async () => {
      const harness = createHarness();
      const accepted = Object.assign(new OnboardingEntity(), { id: 'onboarding-1' });
      const unlinked = Object.assign(new OnboardingEntity(), { id: 'onboarding-2' });

      harness.queryBuilder.getMany.mockResolvedValue([accepted, unlinked]);
      (harness.repositoryMock.find as jest.Mock).mockResolvedValue([
        { onboardingId: 'onboarding-1', agreementStatus: 'current' },
      ]);

      const result = await harness.sut.findAdminExportBatch(
        harness.manager,
        ORGANIZATION_ID,
        createQuery(),
        null,
        500,
      );

      expect(harness.queryBuilder.leftJoinAndMapOne).not.toHaveBeenCalled();
      expect(harness.manager.getRepository).toHaveBeenCalledWith(OnboardingAgreementStatusView);
      expect(harness.repositoryMock.find).toHaveBeenCalledWith({
        where: { onboardingId: In(['onboarding-1', 'onboarding-2']) },
      });
      expect(result.map((onboarding) => onboarding.getAgreementStatus())).toEqual([
        'current',
        'not_accepted',
      ]);
    });

    it('joins the view and skips the lookup when filtering on agreement status', async () => {
      const harness = createHarness();

      harness.queryBuilder.getMany.mockResolvedValue([
        Object.assign(new OnboardingEntity(), { id: 'onboarding-1' }),
      ]);

      await harness.sut.findAdminExportBatch(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ agreementStatus: 'outdated' }),
        null,
        500,
      );

      expect(harness.queryBuilder.leftJoinAndMapOne).toHaveBeenCalledWith(
        'onboarding.agreementStatusView',
        OnboardingAgreementStatusView,
        'agreementStatusView',
        'agreementStatusView.onboardingId = onboarding.id',
      );
      expect(findStatusFilter(harness.queryBuilder)).toBeDefined();
      expect(harness.repositoryMock.find).not.toHaveBeenCalled();
    });

    it('skips the status lookup for an empty batch', async () => {
      const harness = createHarness();

      await harness.sut.findAdminExportBatch(
        harness.manager,
        ORGANIZATION_ID,
        createQuery(),
        null,
        500,
      );

      expect(harness.repositoryMock.find).not.toHaveBeenCalled();
    });
  });

  describe('the organization condition', () => {
    const organizationFilter = (queryBuilder: ReturnType<typeof createQueryBuilderMock>) =>
      queryBuilder.andWhere.mock.calls.filter(([condition]) =>
        String(condition).includes('onboarding.organizationId'),
      );

    it.each([['findForAdmin'], ['findAdminExportBatch'], ['findWorkflowVersionsForAdmin']])(
      'narrows %s to the organization with a bound parameter',
      async (method) => {
        const harness = createHarness();
        const query = createQuery();

        if (method === 'findForAdmin') {
          await harness.sut.findForAdmin(harness.manager, ORGANIZATION_ID, query);
        } else if (method === 'findAdminExportBatch') {
          await harness.sut.findAdminExportBatch(harness.manager, ORGANIZATION_ID, query, null, 5);
        } else {
          await harness.sut.findWorkflowVersionsForAdmin(harness.manager, ORGANIZATION_ID, query);
        }

        expect(organizationFilter(harness.queryBuilder)).toEqual([
          ['onboarding.organizationId = :organizationId', { organizationId: ORGANIZATION_ID }],
        ]);
      },
    );

    it('narrows findByIdInOrganization to the id and the organization', async () => {
      const harness = createHarness();

      await harness.sut.findByIdInOrganization(harness.manager, ORGANIZATION_ID, 'onboarding-1');

      expect(harness.queryBuilder.where).toHaveBeenCalledWith('onboarding.id = :id', {
        id: 'onboarding-1',
      });
      expect(organizationFilter(harness.queryBuilder)).toEqual([
        ['onboarding.organizationId = :organizationId', { organizationId: ORGANIZATION_ID }],
      ]);
    });
  });

  describe('findWorkflowVersionsForAdmin', () => {
    it('applies the filters and returns distinct pairs with numeric versions', async () => {
      const harness = createHarness();

      harness.queryBuilder.getRawMany.mockResolvedValue([
        { workflowVersionId: 'version-2', workflowKey: 'passport-check', version: '2' },
      ]);

      const result = await harness.sut.findWorkflowVersionsForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ workflowId: 'passport-check' }),
      );

      expect(harness.queryBuilder.andWhere).toHaveBeenCalledWith('workflow.key = :workflowId', {
        workflowId: 'passport-check',
      });
      expect(harness.queryBuilder.distinct).toHaveBeenCalledWith(true);
      expect(result).toEqual([
        { workflowVersionId: 'version-2', workflowKey: 'passport-check', version: 2 },
      ]);
    });

    it('does not join the agreement-status view without an agreement-status filter', async () => {
      const harness = createHarness();

      await harness.sut.findWorkflowVersionsForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery(),
      );

      expect(harness.queryBuilder.leftJoinAndMapOne).not.toHaveBeenCalled();
    });

    it('joins the view and filters on it when filtering on agreement status', async () => {
      const harness = createHarness();

      await harness.sut.findWorkflowVersionsForAdmin(
        harness.manager,
        ORGANIZATION_ID,
        createQuery({ agreementStatus: 'outdated' }),
      );

      expect(harness.queryBuilder.leftJoinAndMapOne).toHaveBeenCalledWith(
        'onboarding.agreementStatusView',
        OnboardingAgreementStatusView,
        'agreementStatusView',
        'agreementStatusView.onboardingId = onboarding.id',
      );
      expect(findStatusFilter(harness.queryBuilder)).toBeDefined();
    });
  });

  describe('lockAndRefreshPreflight', () => {
    it('copies scores from the locked row onto the in-memory entity', async () => {
      const harness = createHarness();
      const onboarding = Object.assign(new OnboardingEntity(), {
        id: 'onboarding-1',
        workflowVersionId: '01912345-6789-7abc-8def-00000000f001',
        status: 'awaiting_user',
        currentStep: 'collect_profile',
        context: {},
        expiresAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
        completedAt: null,
        rejectionReason: null,
        scores: {},
      });
      const persistedOnboarding = Object.assign(new OnboardingEntity(), {
        id: 'onboarding-1',
        workflowVersionId: '01912345-6789-7abc-8def-00000000f001',
        status: 'awaiting_user',
        currentStep: 'collect_profile',
        context: {},
        expiresAt: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:05:00.000Z'),
        completedAt: null,
        rejectionReason: null,
        scores: { risk: 40 },
      });
      (harness.repositoryMock.findOne as jest.Mock).mockResolvedValue(persistedOnboarding);

      await harness.sut.lockAndRefreshPreflight(harness.manager, onboarding);

      expect(onboarding.scores).toEqual({ risk: 40 });
    });

    it('copies the parked connector from the locked row onto the in-memory entity', async () => {
      const harness = createHarness();
      const onboarding = Object.assign(new OnboardingEntity(), {
        id: 'onboarding-1',
        pendingConnector: null,
      });
      const pendingConnector = {
        connectorName: 'kyc_step',
        connectorId: 'veriff_kyc',
        connectorOrder: 1,
        providerReference: 'session-1',
      };
      (harness.repositoryMock.findOne as jest.Mock).mockResolvedValue(
        Object.assign(new OnboardingEntity(), { id: 'onboarding-1', pendingConnector }),
      );

      await harness.sut.lockAndRefreshPreflight(harness.manager, onboarding);

      expect(onboarding.pendingConnector).toEqual(pendingConnector);
    });
  });

  describe('createInitial', () => {
    it('stores the initial row with its parked connector', async () => {
      const harness = createHarness();
      const data = {
        id: 'onboarding-1',
        organizationId: 'org_default',
        workflowVersionId: '01912345-6789-7abc-8def-00000000f001',
        status: 'awaiting_user',
        currentStep: 'collect_profile',
        context: {},
        expiresAt: null,
        completedAt: null,
        rejectionReason: null,
        scores: {},
        pendingConnector: null,
        customerId: null,
        customerExternalId: null,
        businessExternalId: null,
      } as const;
      (harness.repositoryMock.create as jest.Mock).mockReturnValue(data);
      (harness.repositoryMock.save as jest.Mock).mockResolvedValue(data);

      await harness.sut.createInitial(harness.manager, data);

      expect(harness.repositoryMock.create).toHaveBeenCalledWith(data);
    });
  });
});
