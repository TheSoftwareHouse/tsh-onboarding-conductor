import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool, PoolClient } from 'pg';
import { ADMIN_ACCESS_UNKNOWN_ACTOR } from '../audit/audit.types';
import { AppMode } from '../config/app.config';
import { generateUuidV7 } from '../utils/uuid.util';
import {
  AUTH_CHANGE_AUDIT,
  type AuthChangeAuditPort,
  type AuthChangeEvent,
} from './auth-change-audit.port';
import { BETTER_AUTH_POOL } from './better-auth/better-auth.tokens';
import { hasSuperadminRole, SUPERADMIN_ROLE } from './domain/admin-permissions';
import {
  GRANTED_ORGANIZATION_ROLE,
  planGrants,
  planRevocations,
  type MemberRow,
  type MembershipChange,
} from './domain/superadmin-membership';

const MEMBER_COLUMNS =
  '"id", "organizationId", "userId", "role", "superadminGrant", "roleBeforeGrant"';

/** Held for the length of a membership transaction, so plans run one at a time across replicas. */
const MEMBERSHIP_LOCK_NAME = 'auth.superadmin-membership';

type Queryable = Pick<PoolClient, 'query'>;

const SUPERADMIN_ROLE_MATCH = `$1 = ANY(string_to_array("role", ','))`;

const logger = new Logger('SuperadminMembership');

/**
 * Keeps every super admin an `admin` member of every organisation. better-auth's server-side
 * `updateMemberRole` needs a request session and `addMember` cannot set the grant columns
 * (`input: false`), so the rows are written here through the auth pool.
 */
@Injectable()
export class SuperadminMembershipService {
  constructor(
    private readonly configService: ConfigService,
    @Inject(BETTER_AUTH_POOL) private readonly pool: Pool | null,
    @Inject(AUTH_CHANGE_AUDIT) private readonly authChangeAudit: AuthChangeAuditPort,
  ) {}

  /** Makes the user's memberships follow the role stored for them, read inside the locked transaction. */
  async syncUser(userId: string, actorId: string): Promise<void> {
    await this.apply(async (db) => {
      const { rows } = await db.query('SELECT "role" FROM "user" WHERE "id" = $1', [userId]);

      if (rows.length === 0) {
        return [];
      }

      return hasSuperadminRole(rows[0].role as string | null)
        ? this.planGrantsFor([userId], await this.findOrganizationIds(db), db)
        : planRevocations(await this.findGrantedRows(db, '"userId" = $1', [userId]));
    }, actorId);
  }

  /** Engine start: grants every super admin and revokes grants left on a user who no longer is one. */
  async reconcile(): Promise<void> {
    // A worker-only process runs no migrations (app.module.ts), so the columns may not exist yet.
    if (!this.pool || this.configService.get<AppMode>('MODE') === AppMode.WORKER_ONLY) {
      return;
    }

    await this.apply(async (db) => {
      const superadminIds = await this.findSuperadminIds(db);
      const grants = await this.planGrantsFor(
        superadminIds,
        await this.findOrganizationIds(db),
        db,
      );
      const stale = await this.findGrantedRows(db, 'NOT ("userId" = ANY($1))', [superadminIds]);

      return [...grants, ...planRevocations(stale)];
    }, ADMIN_ACCESS_UNKNOWN_ACTOR);
  }

  private async planGrantsFor(
    userIds: string[],
    organizationIds: string[],
    db: Queryable,
  ): Promise<MembershipChange[]> {
    if (userIds.length === 0 || organizationIds.length === 0) {
      return [];
    }

    const { rows } = await db.query(
      `SELECT ${MEMBER_COLUMNS} FROM "member" WHERE "userId" = ANY($1) AND "organizationId" = ANY($2)`,
      [userIds, organizationIds],
    );

    return planGrants(userIds, organizationIds, rows as MemberRow[]);
  }

  private async findGrantedRows(
    db: Queryable,
    where: string,
    params: unknown[],
  ): Promise<MemberRow[]> {
    const { rows } = await db.query(
      `SELECT ${MEMBER_COLUMNS} FROM "member" WHERE "superadminGrant" = true AND ${where}`,
      params,
    );

    return rows as MemberRow[];
  }

  private async findSuperadminIds(db: Queryable): Promise<string[]> {
    const { rows } = await db.query(`SELECT "id" FROM "user" WHERE ${SUPERADMIN_ROLE_MATCH}`, [
      SUPERADMIN_ROLE,
    ]);

    return rows.map((row) => row.id as string);
  }

  private async findOrganizationIds(db: Queryable): Promise<string[]> {
    const { rows } = await db.query('SELECT "id" FROM "organization"');

    return rows.map((row) => row.id as string);
  }

  /**
   * Plans and writes in one transaction under an advisory lock, then audits what actually changed.
   * `auth."member"` has no unique (organizationId, userId), so the lock is what keeps two replicas
   * from both adding the same row; the plan is read inside it, so it is never stale.
   */
  private async apply(
    plan: (db: Queryable) => Promise<MembershipChange[]>,
    actorId: string,
  ): Promise<void> {
    if (!this.pool) {
      return;
    }

    await this.audit(await this.commit(plan), actorId);
  }

  /** Runs the plan and its writes in one transaction under the lock; returns the changes made. */
  private async commit(
    plan: (db: Queryable) => Promise<MembershipChange[]>,
  ): Promise<MembershipChange[]> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [MEMBERSHIP_LOCK_NAME]);

      const applied = await this.write(client, await plan(client));

      await client.query('COMMIT');

      return applied;
    } catch (error) {
      await client.query('ROLLBACK');

      throw error;
    } finally {
      client.release();
    }
  }

  /** One statement per change type; a change another replica already made returns no row and is dropped. */
  private async write(db: Queryable, changes: MembershipChange[]): Promise<MembershipChange[]> {
    const ofType = <T extends MembershipChange['type']>(type: T) =>
      changes.filter(
        (change): change is Extract<MembershipChange, { type: T }> => change.type === type,
      );
    const idsOf = (rows: { id: string }[]) => new Set(rows.map((row) => row.id));
    const applied: MembershipChange[] = [];

    const adds = ofType('add');

    if (adds.length > 0) {
      // NOT EXISTS is a second line only: the advisory lock in `apply` is what serialises plans.
      const { rows } = await db.query(
        `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt", "superadminGrant", "roleBeforeGrant")
         SELECT t."id", t."organizationId", t."userId", $4, now(), true, NULL
         FROM unnest($1::text[], $2::text[], $3::text[]) AS t("id", "organizationId", "userId")
         WHERE NOT EXISTS (SELECT 1 FROM "member" m WHERE m."organizationId" = t."organizationId" AND m."userId" = t."userId")
         RETURNING "organizationId", "userId"`,
        [
          adds.map(() => generateUuidV7()),
          adds.map((change) => change.organizationId),
          adds.map((change) => change.userId),
          GRANTED_ORGANIZATION_ROLE,
        ],
      );
      const added = new Set(rows.map((row) => `${row.userId}:${row.organizationId}`));

      applied.push(
        ...adds.filter((change) => added.has(`${change.userId}:${change.organizationId}`)),
      );
    }

    const grants = ofType('grant');

    if (grants.length > 0) {
      const { rows } = await db.query(
        `UPDATE "member" m SET "role" = $3, "superadminGrant" = true, "roleBeforeGrant" = t."before"
         FROM unnest($1::text[], $2::text[]) AS t("id", "before")
         WHERE m."id" = t."id" AND m."superadminGrant" = false
         RETURNING m."id"`,
        [
          grants.map((change) => change.memberId),
          grants.map((change) => change.roleBeforeGrant),
          GRANTED_ORGANIZATION_ROLE,
        ],
      );
      const done = idsOf(rows);

      applied.push(...grants.filter((change) => done.has(change.memberId)));
    }

    const restores = ofType('restore');

    if (restores.length > 0) {
      const { rows } = await db.query(
        `UPDATE "member" m SET "role" = t."role", "superadminGrant" = false, "roleBeforeGrant" = NULL
         FROM unnest($1::text[], $2::text[]) AS t("id", "role")
         WHERE m."id" = t."id" AND m."superadminGrant" = true
         RETURNING m."id"`,
        [restores.map((change) => change.memberId), restores.map((change) => change.role)],
      );
      const done = idsOf(rows);

      applied.push(...restores.filter((change) => done.has(change.memberId)));
    }

    const removes = ofType('remove');

    if (removes.length > 0) {
      const { rows } = await db.query(
        'DELETE FROM "member" WHERE "id" = ANY($1) AND "superadminGrant" = true RETURNING "id"',
        [removes.map((change) => change.memberId)],
      );
      const done = idsOf(rows);

      applied.push(...removes.filter((change) => done.has(change.memberId)));
    }

    return applied;
  }

  /** Best-effort, like every auth audit write: a failure is logged and never undoes the change. */
  private async audit(applied: MembershipChange[], actorId: string): Promise<void> {
    if (applied.length === 0) {
      return;
    }

    try {
      const { rows } = await this.pool.query(
        'SELECT "id", "email" FROM "user" WHERE "id" = ANY($1)',
        [[...new Set(applied.map((change) => change.userId))]],
      );
      const emails = new Map(rows.map((row) => [row.id as string, row.email as string]));

      await this.authChangeAudit.record(
        applied.map((change): AuthChangeEvent => {
          const granted = change.type === 'add' || change.type === 'grant';
          const role = granted
            ? GRANTED_ORGANIZATION_ROLE
            : change.type === 'restore'
              ? change.role
              : undefined;

          return {
            action: granted
              ? 'auth.superadmin_membership_granted'
              : 'auth.superadmin_membership_revoked',
            actorId,
            resourceType: 'operator',
            resourceId: change.userId,
            metadata: {
              email: emails.get(change.userId),
              ...(role && { role }),
              organizationId: change.organizationId,
            },
          };
        }),
      );
    } catch (error: unknown) {
      logger.error(
        `AUTH_CHANGE_AUDIT_FAILED reason=${JSON.stringify(
          error instanceof Error ? error.message : 'unknown',
        )}`,
      );
    }
  }
}
