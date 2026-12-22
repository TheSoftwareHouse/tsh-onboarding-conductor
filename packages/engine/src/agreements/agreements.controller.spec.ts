import { GUARDS_METADATA } from '@nestjs/common/constants';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import type { ArgumentMetadata } from '@nestjs/common';
import { PaginationQueryDto } from '../pagination';
import { ADMIN_ACCESS_UNKNOWN_ACTOR } from '../audit/audit.types';
import {
  ADMIN_PERMISSION_METADATA,
  AdminSessionGuard,
  type AdminAuthenticatedRequest,
} from '../auth/admin-session.guard';
import { AgreementsController } from './agreements.controller';
import type { AgreementsService } from './agreements.service';
import {
  AgreementFamilyParamsDto,
  ListAgreementFamiliesQueryDto,
} from './dto/list-agreement-families.query.dto';
import { PublishAgreementRequestDto } from './dto/publish-agreement.request.dto';
import { AgreementEntity } from './entity/agreement.entity';
import { AgreementVersionEntity } from './entity/agreement-version.entity';

const KEY = 'eu-b2c-terms';

const createAgreement = (version: number) =>
  Object.assign(new AgreementVersionEntity(), {
    agreementVersionId: `01912345-6789-7abc-8def-00000000000${version}`,
    agreementId: '01912345-6789-7abc-8def-0000000000a1',
    version,
    publishedAt: new Date('2026-02-01T00:00:00.000Z'),
    createdAt: new Date('2026-02-01T00:00:00.000Z'),
    agreement: Object.assign(new AgreementEntity(), {
      id: '01912345-6789-7abc-8def-0000000000a1',
      key: KEY,
      type: 'terms_and_conditions',
    }),
  });

const ORGANIZATION = 'organization-1';

const createServiceStub = (): jest.Mocked<AgreementsService> =>
  ({
    publish: jest.fn(),
    listFamilies: jest.fn(),
    listVersions: jest.fn(),
    listWorkflows: jest.fn(),
    findLatestForKeys: jest.fn(),
    linkPending: jest.fn(),
  }) as unknown as jest.Mocked<AgreementsService>;

const createRequest = (session?: { userId: string }) =>
  ({ adminSession: session }) as unknown as AdminAuthenticatedRequest;

const validate = async (dto: object, metatype: ArgumentMetadata['metatype']) =>
  new ValidationPipe({ whitelist: true, transform: true }).transform(dto, {
    type: 'body',
    metatype,
  });

describe('AgreementsController', () => {
  it.each([
    ['publish', 'write'],
    ['listFamilies', 'read'],
    ['listVersions', 'read'],
  ] as const)('guards %s with the agreement:%s permission', (method, action) => {
    const handler = AgreementsController.prototype[method];

    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([AdminSessionGuard]);
    expect(Reflect.getMetadata(ADMIN_PERMISSION_METADATA, handler)).toEqual([
      { resource: 'agreement', action },
    ]);
  });

  it('guards listWorkflows with agreement:read and workflow:read, since it returns workflow data', () => {
    const handler = AgreementsController.prototype.listWorkflows;

    expect(Reflect.getMetadata(GUARDS_METADATA, handler)).toEqual([AdminSessionGuard]);
    expect(Reflect.getMetadata(ADMIN_PERMISSION_METADATA, handler)).toEqual([
      { resource: 'agreement', action: 'read' },
      { resource: 'workflow', action: 'read' },
    ]);
  });

  describe('publish', () => {
    it('publishes under the operator behind the token and reports the published version', async () => {
      const service = createServiceStub();
      const published = createAgreement(2);
      service.publish.mockResolvedValue(published);
      const controller = new AgreementsController(service);
      const dto = Object.assign(new PublishAgreementRequestDto(), {
        key: KEY,
        type: 'terms_and_conditions' as const,
      });

      const response = await controller.publish(
        dto,
        createRequest({ userId: 'operator-oid' }),
        ORGANIZATION,
      );

      expect(service.publish).toHaveBeenCalledWith(
        ORGANIZATION,
        KEY,
        'terms_and_conditions',
        'operator-oid',
        undefined,
      );
      expect(response).toEqual({
        id: published.agreementVersionId,
        key: KEY,
        type: 'terms_and_conditions',
        version: 2,
        publishedAt: '2026-02-01T00:00:00.000Z',
      });
    });

    it('names the unknown actor when the guard established no identity', async () => {
      const service = createServiceStub();
      service.publish.mockResolvedValue(createAgreement(1));
      const controller = new AgreementsController(service);
      const dto = Object.assign(new PublishAgreementRequestDto(), {
        key: KEY,
        type: 'terms_and_conditions' as const,
      });

      await controller.publish(dto, createRequest(undefined), ORGANIZATION);

      expect(service.publish).toHaveBeenCalledWith(
        ORGANIZATION,
        KEY,
        'terms_and_conditions',
        ADMIN_ACCESS_UNKNOWN_ACTOR,
        undefined,
      );
    });

    it('passes expectedVersion on to the service', async () => {
      const service = createServiceStub();
      service.publish.mockResolvedValue(createAgreement(1));
      const controller = new AgreementsController(service);
      const dto = Object.assign(new PublishAgreementRequestDto(), {
        key: KEY,
        type: 'terms_and_conditions' as const,
        expectedVersion: 1,
      });

      await controller.publish(dto, createRequest({ userId: 'operator-oid' }), ORGANIZATION);

      expect(service.publish).toHaveBeenCalledWith(
        ORGANIZATION,
        KEY,
        'terms_and_conditions',
        'operator-oid',
        1,
      );
    });

    it.each([
      ['a key outside the identifier shape', { key: 'EU B2C Terms', type: 'terms_and_conditions' }],
      ['a type outside the declared classifications', { key: KEY, type: 'marketing_consent' }],
      ['a missing key', { type: 'terms_and_conditions' }],
      ['an expectedVersion of 0', { key: KEY, type: 'terms_and_conditions', expectedVersion: 0 }],
      [
        'a fractional expectedVersion',
        { key: KEY, type: 'terms_and_conditions', expectedVersion: 1.5 },
      ],
    ])('rejects %s', async (_case, body) => {
      await expect(validate(body, PublishAgreementRequestDto)).rejects.toThrow(BadRequestException);
    });

    it('drops a name, which no agreement carries', async () => {
      const dto = await validate(
        { key: KEY, type: 'terms_and_conditions', name: 'Terms & Conditions' },
        PublishAgreementRequestDto,
      );

      expect(dto).toEqual({ key: KEY, type: 'terms_and_conditions' });
    });
  });

  describe('listFamilies', () => {
    it('reports one page of families with the shared meta envelope', async () => {
      const service = createServiceStub();
      service.listFamilies.mockResolvedValue({
        items: [
          {
            key: KEY,
            type: 'terms_and_conditions',
            currentVersion: 2,
            versionCount: 2,
            usedByCount: 3,
            lastPublishedAt: new Date('2026-02-01T00:00:00.000Z'),
          },
          {
            key: 'unpublished',
            type: 'privacy_notice',
            currentVersion: null,
            versionCount: 0,
            usedByCount: 0,
            lastPublishedAt: null,
          },
        ],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      const controller = new AgreementsController(service);
      const query = Object.assign(new ListAgreementFamiliesQueryDto(), { search: 'eu' });

      const response = await controller.listFamilies(query, ORGANIZATION);

      expect(service.listFamilies).toHaveBeenCalledWith(ORGANIZATION, query);
      expect(response.items[0]).toEqual({
        key: KEY,
        type: 'terms_and_conditions',
        currentVersion: 2,
        versionCount: 2,
        usedByCount: 3,
        lastPublishedAt: '2026-02-01T00:00:00.000Z',
      });
      expect(response.items[1].lastPublishedAt).toBeNull();
      expect(response.meta).toEqual({
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
      });
    });

    it('trims the search term', async () => {
      const dto = await new ValidationPipe({ whitelist: true, transform: true }).transform(
        { search: '  terms ' },
        { type: 'query', metatype: ListAgreementFamiliesQueryDto },
      );

      expect(dto).toMatchObject({ search: 'terms' });
    });

    it.each([
      ['a type outside the declared classifications', { type: 'marketing_consent' }],
      ['a blank search', { search: '   ' }],
    ])('rejects %s', async (_case, query) => {
      await expect(
        new ValidationPipe({ whitelist: true, transform: true }).transform(query, {
          type: 'query',
          metatype: ListAgreementFamiliesQueryDto,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('listVersions', () => {
    it('marks the current version and reports the meta envelope', async () => {
      const service = createServiceStub();
      service.listVersions.mockResolvedValue({
        items: [
          { agreement: createAgreement(2), current: true },
          { agreement: createAgreement(1), current: false },
        ],
        total: 2,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      const controller = new AgreementsController(service);
      const query = Object.assign(new PaginationQueryDto(), { page: 1, limit: 20 });

      const response = await controller.listVersions({ key: KEY }, query, ORGANIZATION);

      expect(service.listVersions).toHaveBeenCalledWith(ORGANIZATION, KEY, query);
      expect(response.items.map(({ version, current }) => [version, current])).toEqual([
        [2, true],
        [1, false],
      ]);
      expect(response.meta.pagination.total).toBe(2);
    });
  });

  describe('listWorkflows', () => {
    it('maps each referencing workflow with its revisions', async () => {
      const service = createServiceStub();
      service.listWorkflows.mockResolvedValue({
        items: [
          {
            workflowId: 'kyc',
            name: 'KYC',
            revisions: [{ version: 1, status: 'published', step: 'terms' }],
          },
        ],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });
      const controller = new AgreementsController(service);

      const response = await controller.listWorkflows(
        { key: KEY },
        new PaginationQueryDto(),
        ORGANIZATION,
      );

      expect(service.listWorkflows).toHaveBeenCalledWith(
        ORGANIZATION,
        KEY,
        expect.any(PaginationQueryDto),
      );
      expect(response.items).toEqual([
        {
          workflowId: 'kyc',
          name: 'KYC',
          revisions: [{ version: 1, status: 'published', step: 'terms' }],
        },
      ]);
    });
  });

  describe('family key parameter', () => {
    it('rejects a key outside the identifier shape', async () => {
      await expect(
        new ValidationPipe({ whitelist: true, transform: true }).transform(
          { key: 'EU B2C' },
          { type: 'param', metatype: AgreementFamilyParamsDto },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
