import {
  Inject,
  Module,
  Optional,
  forwardRef,
  type MiddlewareConsumer,
  type NestModule,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { AdminSessionController } from './admin-session.controller';
import { AuditModule } from '../audit/audit.module';
import { ADMIN_ACCESS_AUDIT, type AdminAccessAuditPort } from './admin-access-audit.port';
import {
  ADMIN_SESSION_VERIFIER,
  type AdminSessionVerifierPort,
} from './admin-session-verifier.port';
import { AUTH_CHANGE_AUDIT, type AuthChangeAuditPort } from './auth-change-audit.port';
import {
  CONSUMER_API_KEY_VERIFIER,
  type ConsumerApiKeyVerifierPort,
} from './consumer-api-key-verifier.port';
import { AuthMailer } from './auth-mailer';
import { AdminSessionGuard } from './admin-session.guard';
import { ConsumerApiKeyGuard } from './consumer-api-key.guard';
import { BetterAuthApiKeyVerifier } from './better-auth/better-auth-api-key.verifier';
import { BetterAuthSessionVerifier } from './better-auth/better-auth-session.verifier';
import { createAuthPool, createBetterAuth } from './better-auth/better-auth.factory';
import { InFlightWork } from './better-auth/in-flight-work';
import { BetterAuthMiddleware } from './better-auth/better-auth.middleware';
import { BETTER_AUTH, BETTER_AUTH_POOL } from './better-auth/better-auth.tokens';
import { loadBetterAuth, type BetterAuthInstance } from './better-auth/load-better-auth';
import { buildOrganizationStatements } from './domain/admin-permissions';
import { ORGANIZATION_ROLE_STATEMENTS } from './admin-session.controller';
import { OrganizationCreatedListeners } from './organization-created-listeners';
import { SuperadminMembershipService } from './superadmin-membership.service';
import { SuperadminSeedService } from './superadmin-seed.service';

const isAdminAuthEnabled = (configService: ConfigService): boolean =>
  configService.get<boolean>('ADMIN_AUTH_ENABLED') === true;

@Module({
  // Deferred both ways: the guard records access decisions in the audit log, and the audit
  // endpoint is itself behind the guard.
  imports: [forwardRef(() => AuditModule)],
  controllers: [AdminSessionController],
  providers: [
    {
      provide: ORGANIZATION_ROLE_STATEMENTS,
      inject: [ConfigService],
      useFactory: async (configService: ConfigService) =>
        isAdminAuthEnabled(configService)
          ? buildOrganizationStatements((await loadBetterAuth()).organizationAccess).roles
          : null,
    },
    {
      provide: BETTER_AUTH_POOL,
      inject: [ConfigService],
      useFactory: (configService: ConfigService): Pool | null =>
        isAdminAuthEnabled(configService) ? createAuthPool(configService) : null,
    },
    {
      provide: BETTER_AUTH,
      inject: [
        ConfigService,
        BETTER_AUTH_POOL,
        AuthMailer,
        AUTH_CHANGE_AUDIT,
        SuperadminMembershipService,
        ADMIN_ACCESS_AUDIT,
        InFlightWork,
        OrganizationCreatedListeners,
      ],
      useFactory: (
        configService: ConfigService,
        pool: Pool | null,
        mailer: AuthMailer,
        authChangeAudit: AuthChangeAuditPort,
        memberships: SuperadminMembershipService,
        accessAudit: AdminAccessAuditPort,
        inFlight: InFlightWork,
        organizationCreated: OrganizationCreatedListeners,
      ) =>
        pool
          ? createBetterAuth(
              configService,
              pool,
              mailer,
              authChangeAudit,
              memberships,
              accessAudit,
              inFlight,
              organizationCreated,
            )
          : null,
    },
    {
      provide: ADMIN_SESSION_VERIFIER,
      inject: [BETTER_AUTH],
      useFactory: (auth: BetterAuthInstance | null): AdminSessionVerifierPort | null =>
        auth ? new BetterAuthSessionVerifier(auth) : null,
    },
    {
      provide: CONSUMER_API_KEY_VERIFIER,
      inject: [BETTER_AUTH],
      useFactory: (auth: BetterAuthInstance | null): ConsumerApiKeyVerifierPort | null =>
        auth ? new BetterAuthApiKeyVerifier(auth) : null,
    },
    AdminSessionGuard,
    ConsumerApiKeyGuard,
    BetterAuthMiddleware,
    AuthMailer,
    SuperadminMembershipService,
    SuperadminSeedService,
    InFlightWork,
    OrganizationCreatedListeners,
  ],
  exports: [
    ADMIN_SESSION_VERIFIER,
    CONSUMER_API_KEY_VERIFIER,
    AdminSessionGuard,
    ConsumerApiKeyGuard,
    BETTER_AUTH,
    OrganizationCreatedListeners,
  ],
})
export class AuthModule implements NestModule, OnModuleDestroy {
  constructor(
    private readonly configService: ConfigService,
    @Optional() @Inject(BETTER_AUTH_POOL) private readonly pool: Pool | null,
    private readonly inFlight: InFlightWork,
  ) {}

  configure(consumer: MiddlewareConsumer): void {
    if (!isAdminAuthEnabled(this.configService)) {
      return;
    }

    // `{*path}` also matches `/v1/auth` itself. Mounted here rather than in main.ts so the e2e
    // suites, which build the app through `Test.createTestingModule`, get the handler too.
    consumer.apply(BetterAuthMiddleware).forRoutes('v1/auth/{*path}');
  }

  /**
   * Runs before every `onApplicationShutdown`, where the audit DataSource closes, so audit rows
   * still in flight land before either connection goes.
   */
  async onModuleDestroy(): Promise<void> {
    await this.inFlight.drain();
    await this.pool?.end();
  }
}
