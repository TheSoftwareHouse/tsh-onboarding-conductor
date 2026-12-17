import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { AppMode } from '../config/app.config';
import { SUPERADMIN_ROLE } from './domain/admin-permissions';
import { BETTER_AUTH, BETTER_AUTH_POOL } from './better-auth/better-auth.tokens';
import type { BetterAuthInstance } from './better-auth/load-better-auth';
import { SuperadminMembershipService } from './superadmin-membership.service';

const SUPERADMIN_DISPLAY_NAME = 'Superadmin';

/** The admin plugin's server-side `createUser`, which the base instance type does not carry. */
type CreateUserApi = {
  createUser(input: {
    body: {
      email: string;
      password: string;
      name: string;
      role: string;
      data: { mustChangePassword: boolean };
    };
  }): Promise<unknown>;
};

/**
 * Creates the first superadmin from `AUTH_SUPERADMIN_EMAIL` / `AUTH_SUPERADMIN_PASSWORD`, flagged to
 * change that password at first sign-in, and refuses to start when no active superadmin exists and
 * the pair is unset (ADR 0076); the reconcile after it makes every super admin `admin` of the
 * default organization, so they can invite.
 */
@Injectable()
export class SuperadminSeedService implements OnApplicationBootstrap {
  private readonly logger = new Logger(SuperadminSeedService.name);

  constructor(
    private readonly configService: ConfigService,
    @Inject(BETTER_AUTH) private readonly auth: BetterAuthInstance | null,
    @Inject(BETTER_AUTH_POOL) private readonly pool: Pool | null,
    private readonly memberships: SuperadminMembershipService,
  ) {}

  // Nest starts every provider's hook at once, so the reconcile that must follow the seed is chained here.
  async onApplicationBootstrap(): Promise<void> {
    await this.seed();
    await this.memberships.reconcile();
  }

  private async seed(): Promise<void> {
    const email = this.configService.get<string>('AUTH_SUPERADMIN_EMAIL');
    const password = this.configService.get<string>('AUTH_SUPERADMIN_PASSWORD');

    // A worker-only process runs no migrations (app.module.ts), so the auth schema may not exist yet.
    if (
      this.configService.get<AppMode>('MODE') === AppMode.WORKER_ONLY ||
      !this.auth ||
      !this.pool
    ) {
      return;
    }

    // Banned superadmins do not count, the same as the last-superadmin guard.
    const { rowCount } = await this.pool.query(
      `SELECT 1 FROM "user" WHERE "banned" IS NOT TRUE AND $1 = ANY(string_to_array("role", ',')) LIMIT 1`,
      [SUPERADMIN_ROLE],
    );

    if (rowCount > 0) {
      return;
    }

    // Sign-up is invite-only, so with no superadmin and no seed nobody could ever sign in.
    if (!email || !password) {
      throw new Error(
        'AUTH_SUPERADMIN_EMAIL and AUTH_SUPERADMIN_PASSWORD are required while no active superadmin exists',
      );
    }

    // Never promoted: the account may be the banned last superadmin, or not one at all.
    if (await this.emailExists(this.pool, email)) {
      throw new Error(
        `${email} already exists and is not an active superadmin; no active superadmin exists to start with`,
      );
    }

    try {
      // No request, so the invite-only hook treats this as a server-side creation.
      await (this.auth.api as unknown as CreateUserApi).createUser({
        // The password sits in the deployment's configuration, so it is replaced at first sign-in.
        body: {
          email,
          password,
          name: SUPERADMIN_DISPLAY_NAME,
          role: SUPERADMIN_ROLE,
          data: { mustChangePassword: true },
        },
      });
    } catch (error) {
      // Another replica seeding at the same moment wins the unique email; anything else is real.
      if (!(await this.emailExists(this.pool, email))) {
        throw error;
      }

      this.logger.warn(`Superadmin seed skipped: ${email} was created concurrently`);

      return;
    }

    this.logger.log(`Seeded superadmin ${email}`);
  }

  private async emailExists(pool: Pool, email: string): Promise<boolean> {
    const { rowCount } = await pool.query(
      'SELECT 1 FROM "user" WHERE lower("email") = lower($1) LIMIT 1',
      [email],
    );

    return rowCount > 0;
  }
}
