import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  countTotalPages,
  paginateQueryBuilder,
  resolvePaginationWindow,
  type PaginatedResult,
  type PaginationWindow,
} from '../pagination';
import { escapeLikeValue } from '../database/escape-like-value';
import { generateUuidV7 } from '../utils/uuid.util';
import { type AgreementType } from './agreement.types';
import { AgreementEntity } from './entity/agreement.entity';
import { AgreementVersionEntity } from './entity/agreement-version.entity';
import { AgreementTypeMismatchException } from './errors/agreement-type-mismatch.exception';
import { AgreementVersionMismatchException } from './errors/agreement-version-mismatch.exception';

/** What the family listing narrows on, beside the inherited `page`/`limit` window. */
export interface AgreementFamilyFilters extends Partial<PaginationWindow> {
  search?: string;
  type?: AgreementType;
}

/** One agreement family with the counts the listing computes. */
export interface AgreementFamily {
  key: string;
  type: AgreementType;
  currentVersion: number | null;
  versionCount: number;
  lastPublishedAt: Date | null;
}

interface AgreementFamilyRow {
  key: string;
  type: AgreementType;
  current_version: number | null;
  version_count: string;
  last_published_at: Date | null;
}

/** One `agreement_versions` row as Postgres hands it back from a statement written by hand. */
interface AgreementVersionRow {
  agreement_version_id: string;
  agreement_id: string;
  version: number;
  published_at: Date;
  created_at: Date;
}

/** One `agreements`-joined-to-`agreement_versions` row, as the bulk latest-version read returns it. */
interface LatestAgreementVersionRow extends AgreementVersionRow {
  key: string;
  type: AgreementType;
}

function toAgreementVersion(
  row: AgreementVersionRow,
  key: string,
  type: AgreementType,
): AgreementVersionEntity {
  return Object.assign(new AgreementVersionEntity(), {
    agreementVersionId: row.agreement_version_id,
    agreementId: row.agreement_id,
    version: row.version,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    agreement: Object.assign(new AgreementEntity(), { id: row.agreement_id, key, type }),
  });
}

/**
 * Reads and writes over `agreements`, the family rows, and `agreement_versions`, their published
 * versions. Every method takes the caller's `EntityManager`, so a publish that also writes links
 * and audit rows keeps all of it in one transaction.
 */
@Injectable()
export class AgreementsRepository {
  /**
   * Publishes the next version of a family within `organizationId`: `1` when the family is new, `MAX(version) + 1`
   * otherwise. The family row is inserted only when `key` is new — an existing one is left
   * untouched and re-read, the same "insert, then re-read by the unique column" shape
   * `WorkflowsRepository.publishFromFiles` uses for the same reason: `DO NOTHING` never trusts the
   * candidate id it just tried, because a concurrent insert may have won it first.
   *
   * `expectedVersion` is checked before the type comparison and again after the insert; a mismatch rolls back (ADR 0064).
   *
   * That re-read is also the type check. `type` belongs to the family, so a publish naming an
   * existing `key` under another type is refused — and it is refused here, after the insert,
   * rather than by a lookup before it: a check that ran first would pass for two concurrent
   * first publishes of one key with different types, and the loser would then write version 2
   * under the winner's type. Reading the stored type after `DO NOTHING` sees whichever insert
   * won, so the mismatch cannot slip through the gap between a check and a write.
   *
   * The version itself is derived by the statement that inserts it, never read into JavaScript
   * and sent back, so nothing can act on a number that went stale between the read and the write.
   * Two concurrent publishes on one family can still derive the same number; the loser hits
   * `UNIQUE (agreement_id, version)` and the caller maps that violation to its conflict error
   * rather than this repository serializing publishes that almost never collide. The pointer is
   * set last, so `agreements.current_version_id` names the version this call just wrote as soon
   * as it resolves.
   */
  async createNextVersion(
    manager: EntityManager,
    organizationId: string,
    key: string,
    type: AgreementType,
    expectedVersion?: number,
  ): Promise<AgreementVersionEntity> {
    await manager.query(
      `INSERT INTO agreements (id, key, type, organization_id)
       VALUES ($1::uuid, $2::varchar, $3::varchar, $4::text)
       ON CONFLICT ON CONSTRAINT uq_agreements_organization_key DO NOTHING`,
      [generateUuidV7(), key, type, organizationId],
    );

    const [{ id: agreementId, type: storedType, current_version: currentVersion }] =
      await manager.query<{ id: string; type: AgreementType; current_version: number | null }[]>(
        `SELECT a.id, a.type,
                (SELECT MAX(v.version) FROM agreement_versions v WHERE v.agreement_id = a.id) AS current_version
           FROM agreements a
          WHERE a.organization_id = $1::text AND a.key = $2::varchar`,
        [organizationId, key],
      );

    if (expectedVersion !== undefined && expectedVersion !== (currentVersion ?? 0) + 1) {
      throw new AgreementVersionMismatchException(key, expectedVersion, currentVersion);
    }

    if (storedType !== type) {
      throw new AgreementTypeMismatchException(key, storedType, type);
    }

    const [version] = await manager.query<AgreementVersionRow[]>(
      `INSERT INTO agreement_versions (agreement_version_id, agreement_id, version, published_at)
       SELECT $1::uuid, $2::uuid, COALESCE(MAX(existing.version), 0) + 1, now()
         FROM agreement_versions existing
        WHERE existing.agreement_id = $2::uuid
       RETURNING agreement_version_id, agreement_id, version, published_at, created_at`,
      [generateUuidV7(), agreementId],
    );

    if (expectedVersion !== undefined && version.version !== expectedVersion) {
      throw new AgreementVersionMismatchException(
        key,
        expectedVersion,
        version.version > 1 ? version.version - 1 : null,
      );
    }

    await manager.query(`UPDATE agreements SET current_version_id = $1::uuid WHERE id = $2::uuid`, [
      version.agreement_version_id,
      agreementId,
    ]);

    return toAgreementVersion(version, key, storedType);
  }

  /**
   * The highest published version of each of several families, keyed by family. One statement for
   * the whole set: an onboarding start resolves every key its workflow declares at once rather
   * than paying a round trip per family. A key with nothing published is absent from the map, so
   * the caller can tell it apart and refuse the start.
   */
  async findLatestForKeys(
    manager: EntityManager,
    organizationId: string,
    keys: readonly string[],
  ): Promise<Map<string, AgreementVersionEntity>> {
    if (keys.length === 0) {
      return new Map();
    }

    const rows = await manager.query<LatestAgreementVersionRow[]>(
      `SELECT agreement.key AS key,
              agreement.type AS type,
              version.agreement_version_id AS agreement_version_id,
              version.agreement_id AS agreement_id,
              version.version AS version,
              version.published_at AS published_at,
              version.created_at AS created_at
         FROM agreements agreement
         JOIN agreement_versions version ON version.agreement_version_id = agreement.current_version_id
        WHERE agreement.organization_id = $1::text AND agreement.key = ANY($2::text[])`,
      [organizationId, [...keys]],
    );

    return new Map(rows.map((row) => [row.key, toAgreementVersion(row, row.key, row.type)]));
  }

  /**
   * The version of each family a submit records for this onboarding: the highest version it is
   * linked to, or the family's current one when it holds no link (ADR 0064). A key with nothing
   * published is absent from the map, as in `findLatestForKeys`.
   */
  async findForOnboarding(
    manager: EntityManager,
    organizationId: string,
    onboardingId: string,
    keys: readonly string[],
  ): Promise<Map<string, AgreementVersionEntity>> {
    if (keys.length === 0) {
      return new Map();
    }

    const rows = await manager.query<LatestAgreementVersionRow[]>(
      `SELECT DISTINCT ON (agreement.key)
              agreement.key AS key,
              agreement.type AS type,
              version.agreement_version_id AS agreement_version_id,
              version.agreement_id AS agreement_id,
              version.version AS version,
              version.published_at AS published_at,
              version.created_at AS created_at
         FROM agreements agreement
         JOIN agreement_versions version ON version.agreement_id = agreement.id
         LEFT JOIN onboarding_agreements link
           ON link.agreement_version_id = version.agreement_version_id
          AND link.onboarding_id = $3::uuid
        WHERE agreement.organization_id = $1::text
          AND agreement.key = ANY($2::text[])
          AND (link.onboarding_id IS NOT NULL OR version.agreement_version_id = agreement.current_version_id)
        ORDER BY agreement.key, (link.onboarding_id IS NOT NULL) DESC, version.version DESC`,
      [organizationId, [...keys], onboardingId],
    );

    return new Map(rows.map((row) => [row.key, toAgreementVersion(row, row.key, row.type)]));
  }

  /** One family by its key within the organization, or `undefined` when the key matches no row there. */
  async findFamilyByKey(
    manager: EntityManager,
    organizationId: string,
    key: string,
  ): Promise<AgreementEntity | undefined> {
    const family = await manager
      .getRepository(AgreementEntity)
      .findOne({ where: { organizationId, key } });

    return family ?? undefined;
  }

  /** One page of families with their computed counts, ordered by key. */
  async listFamilies(
    manager: EntityManager,
    organizationId: string,
    filters?: AgreementFamilyFilters,
  ): Promise<PaginatedResult<AgreementFamily>> {
    const { page, limit } = resolvePaginationWindow(filters);
    const parameters: unknown[] = [organizationId];
    const conditions: string[] = ['a.organization_id = $1::text'];

    if (filters?.search !== undefined) {
      parameters.push(`%${escapeLikeValue(filters.search)}%`);
      conditions.push(`a.key ILIKE $${parameters.length} ESCAPE '\\'`);
    }

    if (filters?.type !== undefined) {
      parameters.push(filters.type);
      conditions.push(`a.type = $${parameters.length}::varchar`);
    }

    const predicate = conditions.join(' AND ');
    const [{ total }] = await manager.query<{ total: string }[]>(
      `SELECT count(*) AS total FROM agreements a WHERE ${predicate}`,
      parameters,
    );
    const rows = await manager.query<AgreementFamilyRow[]>(
      `SELECT a.key AS key,
              a.type AS type,
              current_version.version AS current_version,
              count(av.agreement_version_id) AS version_count,
              max(av.published_at) AS last_published_at
         FROM agreements a
         LEFT JOIN agreement_versions av ON av.agreement_id = a.id
         LEFT JOIN agreement_versions current_version
           ON current_version.agreement_version_id = a.current_version_id
        WHERE ${predicate}
        GROUP BY a.id, current_version.version
        ORDER BY a.key ASC
        LIMIT $${parameters.length + 1} OFFSET $${parameters.length + 2}`,
      [...parameters, limit, (page - 1) * limit],
    );
    const totalCount = Number(total ?? 0);

    return {
      items: rows.map((row) => ({
        key: row.key,
        type: row.type,
        currentVersion: row.current_version,
        versionCount: Number(row.version_count),
        lastPublishedAt: row.last_published_at,
      })),
      total: totalCount,
      page,
      limit,
      totalPages: countTotalPages(totalCount, limit),
    };
  }

  /** One page of a family's published versions, newest first. */
  async listVersions(
    manager: EntityManager,
    agreementId: string,
    window?: Partial<PaginationWindow>,
  ): Promise<PaginatedResult<AgreementVersionEntity>> {
    const queryBuilder = manager
      .getRepository(AgreementVersionEntity)
      .createQueryBuilder('version')
      .innerJoinAndSelect('version.agreement', 'agreement')
      .where('version.agreementId = :agreementId', { agreementId })
      .orderBy('version.version', 'DESC');

    return paginateQueryBuilder(queryBuilder, resolvePaginationWindow(window));
  }
}
