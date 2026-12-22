import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AppMode } from '../config/app.config';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import type { OrganizationSigningSecretEntity } from './entity/organization-signing-secret.entity';
import { SigningSecretsRepository } from './signing-secrets.repository';
import { SigningSecretsService } from './signing-secrets.service';

const ORG = 'org-1';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const HOUR_MS = 3_600_000;
const WINDOW_HOURS = 24;
const SECRET_PATTERN = /^whsec_[A-Za-z0-9+/]{43}=$/;

function row(overrides: Partial<OrganizationSigningSecretEntity> = {}) {
  return Object.assign(
    {
      id: 'id-1',
      organizationId: ORG,
      secret: 'whsec_current',
      previousSecret: null,
      previousExpiresAt: null,
      rotatedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    },
    overrides,
  ) as OrganizationSigningSecretEntity;
}

function createSut(
  options: { existing?: OrganizationSigningSecretEntity | null; mode?: AppMode } = {},
) {
  const manager = {} as EntityManager;
  // A manager of its own, so a spec can tell a write in the transaction from one outside it.
  const transactionManager = {} as EntityManager;
  const dataSource = {
    manager,
    transaction: jest.fn(async (work: (m: EntityManager) => Promise<unknown>) =>
      work(transactionManager),
    ),
  } as unknown as jest.Mocked<DataSource>;
  const store = { current: options.existing === undefined ? null : options.existing };
  const repository = {
    lock: jest.fn().mockResolvedValue(undefined),
    findByOrganizationId: jest.fn(async () => store.current),
    findOrganizationIdsWithoutSecret: jest.fn().mockResolvedValue([]),
    insert: jest.fn(async (_m: EntityManager, organizationId: string, secret: string) => {
      store.current = row({ organizationId, secret });

      return store.current;
    }),
    rotate: jest.fn(
      async (
        _m: EntityManager,
        current: OrganizationSigningSecretEntity,
        secret: string,
        rotatedAt: Date,
        previousExpiresAt: Date,
      ) =>
        Object.assign(current, {
          previousSecret: current.secret,
          secret,
          rotatedAt,
          previousExpiresAt,
        }),
    ),
  } as unknown as jest.Mocked<SigningSecretsRepository>;
  const organizationsRepository = {
    getDefaultId: jest.fn().mockResolvedValue(ORG),
  } as unknown as jest.Mocked<OrganizationsRepository>;
  const auditService = {
    logSigningSecret: jest.fn().mockResolvedValue(undefined),
  } as unknown as jest.Mocked<AuditService>;
  const configService = {
    get: jest.fn((key: string) => (key === 'MODE' ? (options.mode ?? AppMode.ALL) : undefined)),
    getOrThrow: jest.fn(() => WINDOW_HOURS),
  } as unknown as ConfigService;

  return {
    repository,
    auditService,
    dataSource,
    manager,
    transactionManager,
    sut: new SigningSecretsService(
      dataSource,
      repository,
      organizationsRepository,
      auditService,
      configService,
    ),
  };
}

describe('SigningSecretsService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('provision', () => {
    it('creates only the missing rows and audits each as created by the engine, in the same transaction', async () => {
      const { sut, repository, auditService, transactionManager } = createSut();
      repository.findOrganizationIdsWithoutSecret.mockResolvedValue(['org-a', 'org-b']);

      await sut.provision();

      expect(repository.lock).toHaveBeenCalledTimes(1);
      expect(repository.insert).toHaveBeenCalledTimes(2);
      expect(repository.insert).toHaveBeenCalledWith(
        expect.anything(),
        'org-a',
        expect.stringMatching(SECRET_PATTERN),
      );
      expect(auditService.logSigningSecret).toHaveBeenCalledTimes(2);
      expect(auditService.logSigningSecret).toHaveBeenCalledWith(transactionManager, {
        action: 'signing_secret.created',
        actorId: 'engine',
        resourceId: 'org-b',
        metadata: {},
      });
    });

    it('writes nothing when every organization has a secret', async () => {
      const { sut, repository, auditService } = createSut();

      await sut.provision();

      expect(repository.insert).not.toHaveBeenCalled();
      expect(auditService.logSigningSecret).not.toHaveBeenCalled();
    });

    it('is skipped for a worker-only process', async () => {
      const { sut, dataSource } = createSut({ mode: AppMode.WORKER_ONLY });

      await sut.onApplicationBootstrap();

      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('runs at bootstrap otherwise', async () => {
      const { sut, repository } = createSut();

      await sut.onApplicationBootstrap();

      expect(repository.findOrganizationIdsWithoutSecret).toHaveBeenCalled();
    });
  });

  describe('getOrCreateCurrent', () => {
    it('returns the existing row without locking', async () => {
      const existing = row();
      const { sut, repository } = createSut({ existing });

      await expect(sut.getOrCreateCurrent(ORG)).resolves.toBe(existing);
      expect(repository.lock).not.toHaveBeenCalled();
    });

    it('creates and audits the row when missing, in the same transaction', async () => {
      const { sut, repository, auditService, transactionManager } = createSut();

      const created = await sut.getOrCreateCurrent(ORG);

      expect(repository.lock).toHaveBeenCalled();
      expect(created.secret).toMatch(SECRET_PATTERN);
      expect(auditService.logSigningSecret).toHaveBeenCalledWith(
        transactionManager,
        expect.objectContaining({ action: 'signing_secret.created', resourceId: ORG }),
      );
    });
  });

  describe('rotate', () => {
    it('sets previousExpiresAt to now plus the window and audits without any value, in the same transaction', async () => {
      const { sut, auditService, transactionManager } = createSut({ existing: row() });

      const metadata = await sut.rotate('admin-1');

      const expires = new Date(NOW.getTime() + WINDOW_HOURS * HOUR_MS);
      expect(metadata).toEqual({ createdAt: NOW, rotatedAt: NOW, previousExpiresAt: expires });
      expect(auditService.logSigningSecret).toHaveBeenCalledWith(transactionManager, {
        action: 'signing_secret.rotated',
        actorId: 'admin-1',
        resourceId: ORG,
        metadata: { previousExpiresAt: expires.toISOString() },
      });
      expect(JSON.stringify(auditService.logSigningSecret.mock.calls)).not.toContain('whsec_');
    });

    it('fails the rotation inside its transaction when the audit row cannot be written', async () => {
      const { sut, auditService, dataSource } = createSut({ existing: row() });
      auditService.logSigningSecret.mockRejectedValue(new Error('audit insert failed'));

      await expect(sut.rotate('admin-1')).rejects.toThrow('audit insert failed');
      // The rejection comes from inside the transaction callback, so the rotation rolls back.
      await expect(dataSource.transaction.mock.results[0].value).rejects.toThrow(
        'audit insert failed',
      );
    });

    it('drops the oldest secret when rotated twice', async () => {
      const existing = row({ secret: 'whsec_first' });
      const { sut, repository } = createSut({ existing });

      await sut.rotate('admin-1');
      const secondSecret = existing.secret;
      await sut.rotate('admin-1');

      expect(repository.rotate).toHaveBeenCalledTimes(2);
      expect(existing.previousSecret).toBe(secondSecret);
      expect(existing.previousSecret).not.toBe('whsec_first');
      expect(existing.secret).not.toBe(secondSecret);
    });
  });

  describe('reveal and metadata', () => {
    it('returns the value and audits the reveal with no value', async () => {
      const { sut, auditService, manager } = createSut({ existing: row() });

      await expect(sut.reveal('admin-1')).resolves.toEqual({
        secret: 'whsec_current',
        previousExpiresAt: null,
      });

      expect(auditService.logSigningSecret).toHaveBeenCalledWith(manager, {
        action: 'signing_secret.revealed',
        actorId: 'admin-1',
        resourceId: ORG,
        metadata: {},
      });
    });

    it('reports the window only while it is open', async () => {
      const open = new Date(NOW.getTime() + HOUR_MS);
      const { sut } = createSut({
        existing: row({ previousSecret: 'whsec_old', previousExpiresAt: open }),
      });

      await expect(sut.getMetadata()).resolves.toMatchObject({ previousExpiresAt: open });

      jest.setSystemTime(new Date(NOW.getTime() + 2 * HOUR_MS));

      await expect(sut.getMetadata()).resolves.toMatchObject({ previousExpiresAt: null });
    });
  });
});
