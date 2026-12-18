import type { DataSource, EntityManager } from 'typeorm';
import type { AuditService } from '../audit/audit.service';
import {
  ONBOARDING_VERIFICATION_DETAIL_READ_ACTION,
  ONBOARDING_VERIFICATION_IMAGE_READ_ACTION,
} from '../audit/audit.types';
import type { ConsumerApiKey } from '../auth/consumer-api-key-verifier.port';
import { ConnectorAdapterNotRegisteredError } from '../connectors/errors/connector-adapter-not-registered.error';
import { VerificationDetailUnsupportedError } from '../connectors/errors/verification-detail-unsupported.error';
import type { ConnectorExecutionPort } from '../connectors/ports/connector-execution.port';
import type { VerificationDetail } from '../connectors/ports/verification-detail';
import { OnboardingEntity } from './entity/onboarding.entity';
import { OnboardingNotFoundException } from './errors/onboarding-not-found.exception';
import { VerificationDetailNotFoundException } from './errors/verification-detail-not-found.exception';
import { VerificationImageNotFoundException } from './errors/verification-image-not-found.exception';
import type { OnboardingsRepository } from './onboardings.repository';
import { VerificationDetailService } from './verification-detail.service';

describe('VerificationDetailService', () => {
  const manager = { tag: 'transaction-manager' } as unknown as EntityManager;
  const key: ConsumerApiKey = { keyId: 'key-1', organizationId: 'org-1', name: 'Back end' };
  const callOrder: string[] = [];
  const detail: VerificationDetail = {
    identity: {
      firstName: 'Jane',
      middleName: null,
      lastName: 'Doe',
      dateOfBirth: '1990-01-31',
      placeOfBirth: null,
      country: 'POL',
      nationality: 'POL',
      gender: null,
    },
    documents: [],
    images: [],
    screeningHits: [{ listName: 'PEP' }],
  };

  const createOnboarding = (overrides: Partial<OnboardingEntity> = {}) =>
    Object.assign(new OnboardingEntity(), {
      id: 'onboarding-1',
      organizationId: 'org-1',
      verificationReference: { connectorId: 'sumsub_kyc', providerReference: 'applicant-1' },
      ...overrides,
    });

  const createService = (
    options: {
      onboarding?: OnboardingEntity | null;
      adapter?: Record<string, unknown>;
      lookupError?: Error;
      auditFails?: boolean;
      readDetail?: jest.Mock;
      readImage?: jest.Mock;
    } = {},
  ) => {
    callOrder.length = 0;
    const dataSource = {
      transaction: jest.fn(async (work: (entityManager: EntityManager) => Promise<unknown>) => {
        const result = await work(manager);
        callOrder.push('commit');

        return result;
      }),
    } as unknown as DataSource;
    const repository = {
      findById: jest
        .fn()
        .mockResolvedValue(
          options.onboarding === undefined ? createOnboarding() : options.onboarding,
        ),
      save: jest.fn(),
    };
    const readVerificationDetail =
      options.readDetail ??
      jest.fn(async () => {
        callOrder.push('provider');

        return detail;
      });
    const readVerificationImage =
      options.readImage ??
      jest.fn(async () => {
        callOrder.push('provider');

        return { content: Buffer.from('bytes'), mimeType: 'image/jpeg' };
      });
    const adapter =
      'adapter' in options
        ? options.adapter
        : { id: 'sumsub_kyc', readVerificationDetail, readVerificationImage };
    // The real port throws for a connector it cannot hand out; it never returns nothing.
    const port = {
      findAdapterById: options.lookupError
        ? jest.fn(() => {
            throw options.lookupError;
          })
        : jest.fn().mockReturnValue(adapter),
    };
    const audit = {
      logOnboardingRead: jest.fn(async () => {
        callOrder.push('audit');

        if (options.auditFails) {
          throw new Error('audit unavailable');
        }
      }),
    };

    return {
      service: new VerificationDetailService(
        dataSource,
        repository as unknown as OnboardingsRepository,
        audit as unknown as AuditService,
        port as unknown as ConnectorExecutionPort,
      ),
      repository,
      audit,
      readVerificationDetail,
      readVerificationImage,
    };
  };

  describe('getDetail', () => {
    it('writes and commits the audit row before it calls the provider', async () => {
      const { service, audit, readVerificationDetail } = createService();

      const result = await service.getDetail('onboarding-1', key);

      expect(callOrder).toEqual(['audit', 'commit', 'provider']);
      expect(audit.logOnboardingRead).toHaveBeenCalledWith(manager, {
        key,
        onboardingId: 'onboarding-1',
        action: ONBOARDING_VERIFICATION_DETAIL_READ_ACTION,
      });
      expect(readVerificationDetail).toHaveBeenCalledWith('applicant-1');
      expect(result).toMatchObject({
        connectorId: 'sumsub_kyc',
        identity: detail.identity,
        screeningHits: [{ listName: 'PEP' }],
      });
      expect(Number.isNaN(Date.parse(result.readAt))).toBe(false);
    });

    it.each([
      ['unknown', null],
      ['foreign', createOnboarding({ organizationId: 'org-2' })],
    ])('refuses an %s onboarding with no audit row and no provider call', async (_, onboarding) => {
      const { service, audit, readVerificationDetail } = createService({ onboarding });

      await expect(service.getDetail('onboarding-1', key)).rejects.toBeInstanceOf(
        OnboardingNotFoundException,
      );
      expect(audit.logOnboardingRead).not.toHaveBeenCalled();
      expect(readVerificationDetail).not.toHaveBeenCalled();
    });

    it.each([
      ['no reference', { onboarding: createOnboarding({ verificationReference: null }) }],
      ['an unregistered adapter', { lookupError: new ConnectorAdapterNotRegisteredError('gone') }],
      [
        'an adapter without async callbacks',
        { lookupError: new Error('Callback mapping is not supported for connector id=x') },
      ],
      ['an adapter without the capability', { adapter: { id: 'veriff_kyc' } }],
    ])('answers VERIFICATION_DETAIL_NOT_FOUND for %s, with no row', async (_, options) => {
      const { service, audit } = createService(options);

      await expect(service.getDetail('onboarding-1', key)).rejects.toBeInstanceOf(
        VerificationDetailNotFoundException,
      );
      expect(audit.logOnboardingRead).not.toHaveBeenCalled();
    });

    it('maps the kernel unsupported error to the 404 and keeps the row', async () => {
      const readDetail = jest.fn().mockRejectedValue(new VerificationDetailUnsupportedError('x'));
      const { service, audit } = createService({ readDetail });

      await expect(service.getDetail('onboarding-1', key)).rejects.toBeInstanceOf(
        VerificationDetailNotFoundException,
      );
      expect(audit.logOnboardingRead).toHaveBeenCalledTimes(1);
    });

    it('does not call the provider when the audit write fails', async () => {
      const { service, readVerificationDetail } = createService({ auditFails: true });

      await expect(service.getDetail('onboarding-1', key)).rejects.toThrow('audit unavailable');
      expect(readVerificationDetail).not.toHaveBeenCalled();
    });

    it('surfaces a provider failure unchanged and keeps the row', async () => {
      const failure = new Error('provider down');
      const { service, audit } = createService({
        readDetail: jest.fn().mockRejectedValue(failure),
      });

      await expect(service.getDetail('onboarding-1', key)).rejects.toBe(failure);
      expect(audit.logOnboardingRead).toHaveBeenCalledTimes(1);
    });

    it('reads unscoped as an anonymous actor when auth is off and writes nothing to the onboarding', async () => {
      const { service, audit, repository } = createService({
        onboarding: createOnboarding({ organizationId: 'org-2' }),
      });

      await service.getDetail('onboarding-1', null);

      expect(audit.logOnboardingRead).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ key: null }),
      );
      expect(repository.save).not.toHaveBeenCalled();
    });
  });

  describe('readImage', () => {
    it('writes the audit row with the image id before it calls the provider', async () => {
      const { service, audit, readVerificationImage } = createService();

      const image = await service.readImage('onboarding-1', 'img-1', key);

      expect(callOrder).toEqual(['audit', 'commit', 'provider']);
      expect(audit.logOnboardingRead).toHaveBeenCalledWith(manager, {
        key,
        onboardingId: 'onboarding-1',
        imageId: 'img-1',
        action: ONBOARDING_VERIFICATION_IMAGE_READ_ACTION,
      });
      expect(readVerificationImage).toHaveBeenCalledWith('applicant-1', 'img-1');
      expect(image.mimeType).toBe('image/jpeg');
    });

    it.each([
      ['an unknown onboarding', { onboarding: null }],
      ['a foreign onboarding', { onboarding: createOnboarding({ organizationId: 'org-2' }) }],
      ['no reference', { onboarding: createOnboarding({ verificationReference: null }) }],
      ['an unsupported connector', { adapter: { id: 'veriff_kyc' } }],
      ['an unregistered adapter', { lookupError: new ConnectorAdapterNotRegisteredError('gone') }],
    ])('answers VERIFICATION_IMAGE_NOT_FOUND for %s with no row', async (_, options) => {
      const { service, audit } = createService(options);

      await expect(service.readImage('onboarding-1', 'img-1', key)).rejects.toBeInstanceOf(
        VerificationImageNotFoundException,
      );
      expect(audit.logOnboardingRead).not.toHaveBeenCalled();
    });

    it('refuses a malformed image id before anything else', async () => {
      const { service, repository } = createService();

      await expect(service.readImage('onboarding-1', '../etc', key)).rejects.toBeInstanceOf(
        VerificationImageNotFoundException,
      );
      expect(repository.findById).not.toHaveBeenCalled();
    });

    it('answers the 404 when the provider has no such image, keeping the row', async () => {
      const { service, audit } = createService({
        readImage: jest.fn().mockResolvedValue(undefined),
      });

      await expect(service.readImage('onboarding-1', 'img-1', key)).rejects.toBeInstanceOf(
        VerificationImageNotFoundException,
      );
      expect(audit.logOnboardingRead).toHaveBeenCalledTimes(1);
    });

    it('answers the 404 when the kernel reports the capability unsupported', async () => {
      const { service } = createService({
        readImage: jest.fn().mockRejectedValue(new VerificationDetailUnsupportedError('x')),
      });

      await expect(service.readImage('onboarding-1', 'img-1', key)).rejects.toBeInstanceOf(
        VerificationImageNotFoundException,
      );
    });

    it('does not call the provider when the audit write fails', async () => {
      const { service, readVerificationImage } = createService({ auditFails: true });

      await expect(service.readImage('onboarding-1', 'img-1', key)).rejects.toThrow(
        'audit unavailable',
      );
      expect(readVerificationImage).not.toHaveBeenCalled();
    });

    it('surfaces a provider failure unchanged and keeps the row', async () => {
      const failure = new Error('provider down');
      const { service, audit } = createService({ readImage: jest.fn().mockRejectedValue(failure) });

      await expect(service.readImage('onboarding-1', 'img-1', key)).rejects.toBe(failure);
      expect(audit.logOnboardingRead).toHaveBeenCalledTimes(1);
    });

    it('reads as an anonymous actor when auth is off', async () => {
      const { service, audit } = createService();

      await service.readImage('onboarding-1', 'img-1', null);

      expect(audit.logOnboardingRead).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({ key: null }),
      );
    });
  });
});
