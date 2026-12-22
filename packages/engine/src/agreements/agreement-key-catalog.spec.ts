import type { EntityManager } from 'typeorm';
import { AgreementKeyCatalog } from './agreement-key-catalog';
import type { AgreementsRepository } from './agreements.repository';
import type { AgreementVersionEntity } from './entity/agreement-version.entity';

const manager = {} as EntityManager;

describe('AgreementKeyCatalog', () => {
  it('returns the keys with no published version in input order', async () => {
    const findLatestForKeys = jest
      .fn()
      .mockResolvedValue(new Map([['terms', {} as AgreementVersionEntity]]));
    const catalog = new AgreementKeyCatalog({
      findLatestForKeys,
    } as unknown as AgreementsRepository);

    await expect(
      catalog.findUnpublished(manager, 'organization-1', ['b', 'terms', 'a']),
    ).resolves.toEqual(['b', 'a']);
    expect(findLatestForKeys).toHaveBeenCalledWith(manager, 'organization-1', ['b', 'terms', 'a']);
  });
});
