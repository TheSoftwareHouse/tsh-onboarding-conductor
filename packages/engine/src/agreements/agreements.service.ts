import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { type AgreementLinkOrigin } from '../audit/audit.types';
import { isUniqueViolation } from '../database/unique-violation';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { OnboardingAgreementsRepository } from '../onboardings/onboarding-agreements.repository';
import {
  countTotalPages,
  resolvePaginationWindow,
  type PaginatedResult,
  type PaginationWindow,
} from '../pagination';
import {
  WorkflowRegistryService,
  type AgreementReference,
} from '../workflows/workflow-registry.service';
import { AgreementKeyCatalog } from './agreement-key-catalog';
import { type AgreementType } from './agreement.types';
import {
  AgreementsRepository,
  type AgreementFamily,
  type AgreementFamilyFilters,
} from './agreements.repository';
import { AgreementEntity } from './entity/agreement.entity';
import { AgreementVersionEntity } from './entity/agreement-version.entity';
import { AgreementFamilyNotFoundException } from './errors/agreement-family-not-found.exception';
import { AgreementVersionConflictException } from './errors/agreement-version-conflict.exception';

/** The constraint that guards one version per family. */
const AGREEMENT_VERSION_CONSTRAINT = 'uq_agreement_versions_agreement_version';

/** A family as the listing reports it: the stored counts plus how many workflows declare it. */
export type AgreementFamilyListing = AgreementFamily & { usedByCount: number };

/** A published version of a family, flagged when it is the family's current one. */
export type AgreementVersionListing = { agreement: AgreementVersionEntity; current: boolean };

/**
 * Publishing agreement versions, and the links onboardings hold against them.
 *
 * The single entry point for the rest of the engine: the onboardings module resolves families and
 * writes links through here rather than reaching into either repository, so the audit row that
 * must accompany a link cannot be forgotten at a call site.
 */
@Injectable()
export class AgreementsService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AgreementsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly agreementsRepository: AgreementsRepository,
    private readonly onboardingAgreementsRepository: OnboardingAgreementsRepository,
    private readonly workflowRegistryService: WorkflowRegistryService,
    private readonly auditService: AuditService,
    private readonly agreementKeyCatalog: AgreementKeyCatalog,
    private readonly organizationsRepository: OrganizationsRepository,
  ) {}

  /** Warns about each declared agreement key with no published version; a diagnostic, so it never fails the boot. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      for (const organizationId of await this.organizationsRepository.listIds(
        this.dataSource.manager,
      )) {
        const declaredKeys =
          await this.workflowRegistryService.listDeclaredAgreementKeys(organizationId);
        const unpublished = new Set(
          await this.agreementKeyCatalog.findUnpublished(this.dataSource.manager, organizationId, [
            ...declaredKeys.keys(),
          ]),
        );

        for (const [key, workflowIds] of declaredKeys) {
          if (unpublished.has(key)) {
            this.logger.warn(
              `AGREEMENT_NOT_PUBLISHED organization=${organizationId} key=${key} workflows=${workflowIds.join(',')}: onboarding starts of these workflows fail until a version is published`,
            );
          }
        }
      }
    } catch (error) {
      this.logger.error(
        `AGREEMENT_BOOT_CHECK_FAILED reason=${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Publishes the next version and its audit row in one transaction; it touches no onboarding (ADR 0064). */
  async publish(
    organizationId: string,
    key: string,
    type: AgreementType,
    operator: string,
    expectedVersion?: number,
  ): Promise<AgreementVersionEntity> {
    return this.dataSource.transaction(async (manager) => {
      const agreement = await this.agreementsRepository
        .createNextVersion(manager, organizationId, key, type, expectedVersion)
        .catch((error: unknown) => {
          // Read off the driver error rather than caught in the repository: deriving the version
          // inside the INSERT is what keeps the number from going stale, and the price of that is
          // that two concurrent publishes on one family surface as a constraint violation.
          if (isUniqueViolation(error, AGREEMENT_VERSION_CONSTRAINT)) {
            throw new AgreementVersionConflictException(key);
          }

          throw error;
        });

      await this.auditService.logAgreement(manager, {
        action: 'agreement.version_published',
        actorId: operator,
        resourceId: agreement.agreementVersionId,
        metadata: {
          key: agreement.agreement.key,
          type: agreement.agreement.type,
          version: agreement.version,
        },
      });

      return agreement;
    });
  }

  /** One page of families, each with the number of workflows declaring its key. */
  async listFamilies(
    organizationId: string,
    filters: AgreementFamilyFilters,
  ): Promise<PaginatedResult<AgreementFamilyListing>> {
    const page = await this.agreementsRepository.listFamilies(
      this.dataSource.manager,
      organizationId,
      filters,
    );
    const references = await this.workflowRegistryService.listAgreementReferences(organizationId);

    return {
      ...page,
      items: page.items.map((family) => ({
        ...family,
        usedByCount: references.get(family.key)?.length ?? 0,
      })),
    };
  }

  /** One page of a family's versions, newest first, or a 404 when the key names no family. */
  async listVersions(
    organizationId: string,
    key: string,
    window: Partial<PaginationWindow>,
  ): Promise<PaginatedResult<AgreementVersionListing>> {
    const family = await this.getFamily(organizationId, key);
    const page = await this.agreementsRepository.listVersions(
      this.dataSource.manager,
      family.id,
      window,
    );

    return {
      ...page,
      items: page.items.map((agreement) => ({
        agreement,
        current: agreement.agreementVersionId === family.currentVersionId,
      })),
    };
  }

  /** One page of the workflows declaring the family's key, or a 404 when the key names no family. */
  async listWorkflows(
    organizationId: string,
    key: string,
    window: Partial<PaginationWindow>,
  ): Promise<PaginatedResult<AgreementReference>> {
    await this.getFamily(organizationId, key);

    const references =
      (await this.workflowRegistryService.listAgreementReferences(organizationId)).get(key) ?? [];
    const { page, limit } = resolvePaginationWindow(window);

    return {
      items: references.slice((page - 1) * limit, page * limit),
      total: references.length,
      page,
      limit,
      totalPages: countTotalPages(references.length, limit),
    };
  }

  /**
   * The highest published version of each family named, keyed by family. A key with nothing
   * published is absent from the map rather than an error here - what that absence means depends
   * on who asked, and at onboarding start it means the start cannot proceed.
   *
   * Exposed on the service rather than left to the repository so the onboardings module has one
   * door into this feature.
   */
  async findLatestForKeys(
    manager: EntityManager,
    organizationId: string,
    keys: readonly string[],
  ): Promise<Map<string, AgreementVersionEntity>> {
    return this.agreementsRepository.findLatestForKeys(manager, organizationId, keys);
  }

  /** The version of each family a submit records for this onboarding: its linked one, else the current one. */
  async findForOnboarding(
    manager: EntityManager,
    organizationId: string,
    onboardingId: string,
    keys: readonly string[],
  ): Promise<Map<string, AgreementVersionEntity>> {
    return this.agreementsRepository.findForOnboarding(manager, organizationId, onboardingId, keys);
  }

  /**
   * Links one agreement to one onboarding as `pending`, recording `agreement.linked` when the
   * link did not already exist, and reports whether it did.
   *
   * Writes on the caller's manager: the link and its audit row belong to whichever transaction
   * created the onboarding or served the request. Notifying is deliberately left to the caller,
   * which enqueues after its own commit.
   */
  async linkPending(
    manager: EntityManager,
    agreement: AgreementVersionEntity,
    onboardingId: string,
    origin: AgreementLinkOrigin,
  ): Promise<boolean> {
    const [result] = await this.onboardingAgreementsRepository.createPendingLinks(
      manager,
      agreement,
      [onboardingId],
    );

    if (!result.created) {
      return false;
    }

    await this.logLink(manager, agreement, onboardingId, origin);

    return true;
  }

  private async getFamily(organizationId: string, key: string): Promise<AgreementEntity> {
    const family = await this.agreementsRepository.findFamilyByKey(
      this.dataSource.manager,
      organizationId,
      key,
    );

    if (family === undefined) {
      throw new AgreementFamilyNotFoundException();
    }

    return family;
  }

  private async logLink(
    manager: EntityManager,
    agreement: AgreementVersionEntity,
    onboardingId: string,
    origin: AgreementLinkOrigin,
  ): Promise<void> {
    await this.auditService.logAgreement(manager, {
      action: 'agreement.linked',
      resourceId: onboardingId,
      metadata: {
        agreementId: agreement.agreementVersionId,
        key: agreement.agreement.key,
        version: agreement.version,
        origin,
      },
    });
  }
}
