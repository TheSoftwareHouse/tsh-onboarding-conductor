import { EntityManager, Repository } from 'typeorm';
import { OrganizationSigningSecretEntity } from './entity/organization-signing-secret.entity';
import { SigningSecretsRepository } from './signing-secrets.repository';

describe('SigningSecretsRepository', () => {
  const createHarness = () => {
    const entityRepository = {
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((value: object) => value),
      save: jest.fn(async (value: object) => value),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<Repository<OrganizationSigningSecretEntity>>;
    const manager = {
      query: jest.fn().mockResolvedValue([]),
      getRepository: jest.fn().mockReturnValue(entityRepository),
    } as unknown as jest.Mocked<EntityManager>;

    return { sut: new SigningSecretsRepository(), manager, entityRepository };
  };

  it('takes a transaction-scoped advisory lock under its own key', async () => {
    const { sut, manager } = createHarness();

    await sut.lock(manager);

    expect(manager.query).toHaveBeenCalledWith('SELECT pg_advisory_xact_lock(hashtext($1))', [
      'signing_secrets.provisioning',
    ]);
  });

  it('reads the row for an organization', async () => {
    const { sut, manager, entityRepository } = createHarness();

    await sut.findByOrganizationId(manager, 'org-1');

    expect(manager.getRepository).toHaveBeenCalledWith(OrganizationSigningSecretEntity);
    expect(entityRepository.findOne).toHaveBeenCalledWith({ where: { organizationId: 'org-1' } });
  });

  it('lists the organizations that have no secret', async () => {
    const { sut, manager } = createHarness();
    manager.query.mockResolvedValue([{ id: 'org-1' }, { id: 'org-2' }]);

    await expect(sut.findOrganizationIdsWithoutSecret(manager)).resolves.toEqual([
      'org-1',
      'org-2',
    ]);

    const [sql] = manager.query.mock.calls[0];
    expect(sql).toContain('auth."organization"');
    expect(sql).toContain('NOT EXISTS');
  });

  it('inserts a first secret with a fresh uuid and no previous secret', async () => {
    const { sut, manager, entityRepository } = createHarness();

    await sut.insert(manager, 'org-1', 'whsec_x');

    expect(entityRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        organizationId: 'org-1',
        secret: 'whsec_x',
        previousSecret: null,
        previousExpiresAt: null,
        rotatedAt: null,
      }),
    );
  });

  it('moves the current secret to previous when rotating', async () => {
    const { sut, manager, entityRepository } = createHarness();
    const row = Object.assign(new OrganizationSigningSecretEntity(), {
      id: 'id-1',
      organizationId: 'org-1',
      secret: 'whsec_old',
    });
    const now = new Date('2026-12-18T10:00:00.000Z');
    const expires = new Date('2026-12-19T10:00:00.000Z');

    const rotated = await sut.rotate(manager, row, 'whsec_new', now, expires);

    expect(entityRepository.update).toHaveBeenCalledWith(
      { id: 'id-1' },
      {
        secret: 'whsec_new',
        previousSecret: 'whsec_old',
        previousExpiresAt: expires,
        rotatedAt: now,
      },
    );
    expect(rotated).toMatchObject({ secret: 'whsec_new', previousSecret: 'whsec_old' });
  });
});
