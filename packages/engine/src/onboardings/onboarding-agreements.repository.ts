import { EntityManager } from 'typeorm';
import { type AgreementLinkStatus, type AgreementType } from '../agreements/agreement.types';
import { AgreementVersionEntity } from '../agreements/entity/agreement-version.entity';
import { OnboardingAgreementEntity } from './entity/onboarding-agreement.entity';

/** How many onboardings one link statement carries, so the id array never exceeds what Postgres binds. */
const LINK_CHUNK_SIZE = 500;

const PENDING_LINK: AgreementLinkStatus = 'pending';
const ACCEPTED_LINK: AgreementLinkStatus = 'accepted';

/**
 * What happened to one `(onboarding, agreement version)` pair a link write was asked for.
 * `created` is false when the pair was already linked, which is how a retried link call knows not
 * to notify a second time.
 */
export interface AgreementLinkResult {
  onboardingId: string;
  created: boolean;
}

/** One family an onboarding holds, as accepted-versus-latest. */
export interface OnboardingAgreementSummary {
  key: string;
  type: AgreementType;
  latestAgreementId: string;
  latestVersion: number;
  acceptedVersion: number | null;
  acceptedAt: Date | null;
}

interface OnboardingAgreementRow {
  onboardingId: string;
  agreementVersionId: string;
  status: AgreementLinkStatus;
  acceptedAt: Date | null;
  createdAt: Date;
}

/**
 * Reads and writes the `(onboarding, agreement version)` link rows. Every statement here leans on
 * the composite primary key `(onboarding_id, agreement_version_id)`: it is what makes an
 * idempotent link a single `ON CONFLICT` insert instead of a read-then-write race, and what lets
 * an onboarding hold v1 `accepted` beside v2 `pending`.
 *
 * `status` and `accepted_at` are written together on purpose — the table's
 * `ck_onboarding_agreements_accepted_at` constraint rejects either half on its own.
 */
export class OnboardingAgreementsRepository {
  /**
   * Links an agreement version to each onboarding as `pending`, skipping pairs already linked,
   * and reports which of the two happened for every onboarding asked for. A single statement per
   * chunk does both: the data-modifying CTE inserts what it can, and the outer join against its
   * `RETURNING` rows marks the rest as pre-existing.
   */
  async createPendingLinks(
    manager: EntityManager,
    agreementVersion: AgreementVersionEntity,
    onboardingIds: readonly string[],
  ): Promise<AgreementLinkResult[]> {
    const results: AgreementLinkResult[] = [];

    for (let offset = 0; offset < onboardingIds.length; offset += LINK_CHUNK_SIZE) {
      const chunk = onboardingIds.slice(offset, offset + LINK_CHUNK_SIZE);
      const rows = await manager.query<AgreementLinkResult[]>(
        `WITH requested AS (
           SELECT DISTINCT unnest($1::uuid[]) AS onboarding_id
         ), inserted AS (
           INSERT INTO onboarding_agreements (onboarding_id, agreement_version_id, status)
           SELECT requested.onboarding_id, $2, $3 FROM requested
           ON CONFLICT ON CONSTRAINT pk_onboarding_agreements DO NOTHING
           RETURNING onboarding_id
         )
         SELECT requested.onboarding_id AS "onboardingId",
                (inserted.onboarding_id IS NOT NULL) AS created
           FROM requested
           LEFT JOIN inserted ON inserted.onboarding_id = requested.onboarding_id
          ORDER BY requested.onboarding_id`,
        [chunk, agreementVersion.agreementVersionId, PENDING_LINK],
      );

      results.push(...rows);
    }

    return results;
  }

  /**
   * Marks the pair accepted, creating the link when the onboarding was never linked to this
   * version. A step declaration names only a family key, so a submit resolves the latest published
   * version, which has no link row when a version was published mid-flow — that is the path the
   * upsert exists for, not the accept route, which refuses a pair it cannot already find. An
   * already-accepted link keeps its original `accepted_at`, so a replayed accept does not move
   * the timestamp.
   */
  async acceptLink(
    manager: EntityManager,
    agreementVersion: AgreementVersionEntity,
    onboardingId: string,
    acceptedAt: Date,
  ): Promise<OnboardingAgreementEntity> {
    const rows = await manager.query<OnboardingAgreementRow[]>(
      `INSERT INTO onboarding_agreements (onboarding_id, agreement_version_id, status, accepted_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ON CONSTRAINT pk_onboarding_agreements DO UPDATE
         SET status = EXCLUDED.status,
             accepted_at = COALESCE(onboarding_agreements.accepted_at, EXCLUDED.accepted_at)
       RETURNING onboarding_id AS "onboardingId",
                 agreement_version_id AS "agreementVersionId",
                 status,
                 accepted_at AS "acceptedAt",
                 created_at AS "createdAt"`,
      [onboardingId, agreementVersion.agreementVersionId, ACCEPTED_LINK, acceptedAt],
    );

    return Object.assign(new OnboardingAgreementEntity(), rows[0]);
  }

  /**
   * The link one onboarding holds against one published version, or `undefined` when the pair was
   * never linked. What makes the unguarded accept route a read of an existing obligation rather
   * than a second way to create one.
   */
  async findLink(
    manager: EntityManager,
    agreementVersion: AgreementVersionEntity,
    onboardingId: string,
  ): Promise<OnboardingAgreementEntity | undefined> {
    const rows = await manager.query<OnboardingAgreementRow[]>(
      `SELECT onboarding_id AS "onboardingId",
              agreement_version_id AS "agreementVersionId",
              status,
              accepted_at AS "acceptedAt",
              created_at AS "createdAt"
         FROM onboarding_agreements
        WHERE onboarding_id = $1
          AND agreement_version_id = $2`,
      [onboardingId, agreementVersion.agreementVersionId],
    );

    if (rows.length === 0) {
      return undefined;
    }

    return Object.assign(new OnboardingAgreementEntity(), rows[0]);
  }

  /**
   * One row per family this onboarding is linked to, pairing the highest version it accepted
   * with the highest version published. A family it holds but never accepted reports a null
   * accepted version. `latest` scans `agreement_versions` for `MAX(version) GROUP BY
   * agreement_id`, the same definition `OnboardingAgreementStatusView` uses, rather than joining
   * through `agreements.current_version_id` — that pointer is nullable (`ON DELETE SET NULL`), and
   * an inner join through it would silently drop a family this onboarding holds a link for the
   * moment the pointer went null, leaving this endpoint and the status view disagreeing.
   */
  async findSummaries(
    manager: EntityManager,
    onboardingId: string,
  ): Promise<OnboardingAgreementSummary[]> {
    return manager.query<OnboardingAgreementSummary[]>(
      `WITH held AS (
         SELECT DISTINCT published.agreement_id
           FROM onboarding_agreements link
           JOIN agreement_versions published ON published.agreement_version_id = link.agreement_version_id
          WHERE link.onboarding_id = $1
       ), latest_version AS (
         SELECT agreement_id, MAX(version) AS version
           FROM agreement_versions
          GROUP BY agreement_id
       ), latest AS (
         SELECT agreement.id AS agreement_id, agreement.key, agreement.type,
                latest_row.agreement_version_id, latest_row.version
           FROM agreements agreement
           JOIN held ON held.agreement_id = agreement.id
           LEFT JOIN latest_version ON latest_version.agreement_id = agreement.id
           LEFT JOIN agreement_versions latest_row
             ON latest_row.agreement_id = agreement.id
            AND latest_row.version = latest_version.version
       ), accepted AS (
         SELECT published.agreement_id, MAX(published.version) AS version,
                MAX(link.accepted_at) AS accepted_at
           FROM onboarding_agreements link
           JOIN agreement_versions published ON published.agreement_version_id = link.agreement_version_id
          WHERE link.onboarding_id = $1
            AND link.status = $2
          GROUP BY published.agreement_id
       )
       SELECT latest.key AS "key",
              latest.type AS "type",
              latest.agreement_version_id AS "latestAgreementId",
              latest.version AS "latestVersion",
              accepted.version AS "acceptedVersion",
              accepted.accepted_at AS "acceptedAt"
         FROM latest
         LEFT JOIN accepted ON accepted.agreement_id = latest.agreement_id
        ORDER BY latest.key`,
      [onboardingId, ACCEPTED_LINK],
    );
  }
}
