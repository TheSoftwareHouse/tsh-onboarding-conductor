import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AgreementsRepository } from './agreements.repository';

/** Which agreement keys have no published version; the port the workflows module reads agreements through. */
@Injectable()
export class AgreementKeyCatalog {
  constructor(private readonly agreementsRepository: AgreementsRepository) {}

  /** The given keys with no published version in the organization, in input order. */
  async findUnpublished(
    manager: EntityManager,
    organizationId: string,
    keys: readonly string[],
  ): Promise<string[]> {
    const latest = await this.agreementsRepository.findLatestForKeys(manager, organizationId, keys);

    return keys.filter((key) => !latest.has(key));
  }
}
