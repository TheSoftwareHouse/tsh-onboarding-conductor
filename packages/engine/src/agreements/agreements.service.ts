import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { type AgreementLinkOrigin } from '../audit/audit.types';
import { isUniqueViolation } from '../database/unique-violation';
import {
  OnboardingAgreementsRepository,
  type AgreementFanOutOnboarding,
} from '../onboardings/onboarding-agreements.repository';
import {
  countTotalPages,
  resolvePaginationWindow,
  type PaginatedResult,
  type PaginationWindow,
} from '../pagination';
import { WebhookService } from '../webhook/webhook.service';
import { Workflow } from '../workflows/domain/workflow';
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
import { AgreementNotFoundException } from './errors/agreement-not-found.exception';
import { AgreementVersionConflictException } from './errors/agreement-version-conflict.exception';

/** The constraint that guards one version per family. */
const AGREEMENT_VERSION_CONSTRAINT = 'uq_agreement_versions_agreement_version';

/** A published version together with how far its automatic fan-out reached. */
export type PublishedAgreement = {
  agreement: AgreementVersionEntity;
  /** Onboardings this publish linked. Excludes any that already held the new version. */
  linkedOnboardings: number;
};

/** A family as the listing reports it: the stored counts plus how many workflows declare it. */
export type AgreementFamilyListing = AgreementFamily & { usedByCount: number };

/** A published version of a family, flagged when it is the family's current one. */
export type AgreementVersionListing = { agreement: AgreementVersionEntity; current: boolean };

/** One notification a publish owes once its transaction has committed. */
type PendingAgreementNotification = {
  onboarding: AgreementFanOutOnboarding;
  /** The version that onboarding did accept, which the event reports as what it is behind on. */
  previousAcceptedVersion: number;
};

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
    private readonly webhookService: WebhookService,
    private readonly auditService: AuditService,
    private readonly agreementKeyCatalog: AgreementKeyCatalog,
  ) {}

  /** Warns about each declared agreement key with no published version; a diagnostic, so it never fails the boot. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      const declaredKeys = await this.workflowRegistryService.listDeclaredAgreementKeys();
      const unpublished = new Set(
        await this.agreementKeyCatalog.findUnpublished(this.dataSource.manager, [
          ...declaredKeys.keys(),
        ]),
      );

      for (const [key, workflowIds] of declaredKeys) {
        if (unpublished.has(key)) {
          this.logger.warn(
            `AGREEMENT_NOT_PUBLISHED key=${key} workflows=${workflowIds.join(',')}: onboarding starts of these workflows fail until a version is published`,
          );
        }
      }
    } catch (error) {
      this.logger.error(
        `AGREEMENT_BOOT_CHECK_FAILED reason=${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Publishes the next version of a family and links it, as `pending`, to every onboarding whose
   * highest accepted version is now behind.
   *
   * One transaction covers the whole decision - the insert with its family type check, the
   * fan-out's links and every audit row - because a link that survived a rolled-back version would owe an
   * agreement that does not exist. The notifications are enqueued only after that transaction
   * commits, from what the fan-out already returned: an outbox row written inside it would
   * announce an agreement nobody owes if the publish then failed.
   */
  async publish(key: string, type: AgreementType, operator: string): Promise<PublishedAgreement> {
    const published = await this.dataSource.transaction(async (manager) => {
      const agreement = await this.agreementsRepository
        .createNextVersion(manager, key, type)
        .catch((error: unknown) => {
          // Read off the driver error rather than caught in the repository: deriving the version
          // inside the INSERT is what keeps the number from going stale, and the price of that is
          // that two concurrent publishes on one family surface as a constraint violation.
          if (isUniqueViolation(error, AGREEMENT_VERSION_CONSTRAINT)) {
            throw new AgreementVersionConflictException(key);
          }

          throw error;
        });

      const notifications = await this.linkOnboardingsBehind(manager, agreement);

      await this.auditService.logAgreement(manager, {
        action: 'agreement.version_published',
        actorId: operator,
        resourceId: agreement.agreementVersionId,
        metadata: {
          key: agreement.agreement.key,
          type: agreement.agreement.type,
          version: agreement.version,
          linkedOnboardings: notifications.length,
        },
      });

      return { agreement, notifications };
    });

    await this.notifyPending(published.agreement, published.notifications);

    return {
      agreement: published.agreement,
      linkedOnboardings: published.notifications.length,
    };
  }

  /** One page of families, each with the number of workflows declaring its key. */
  async listFamilies(
    filters: AgreementFamilyFilters,
  ): Promise<PaginatedResult<AgreementFamilyListing>> {
    const page = await this.agreementsRepository.listFamilies(this.dataSource.manager, filters);
    const references = await this.workflowRegistryService.listAgreementReferences();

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
    key: string,
    window: Partial<PaginationWindow>,
  ): Promise<PaginatedResult<AgreementVersionListing>> {
    const family = await this.getFamily(key);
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
    key: string,
    window: Partial<PaginationWindow>,
  ): Promise<PaginatedResult<AgreementReference>> {
    await this.getFamily(key);

    const references =
      (await this.workflowRegistryService.listAgreementReferences()).get(key) ?? [];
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
   * One published version by id, or a 404 when the id matches no row. The repository reports
   * absence; turning that into the client-facing error is this module's job, so every caller
   * refuses an unknown id the same way.
   */
  async getById(manager: EntityManager, id: string): Promise<AgreementVersionEntity> {
    const agreement = await this.agreementsRepository.findById(manager, id);

    if (agreement === undefined) {
      throw new AgreementNotFoundException();
    }

    return agreement;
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
    keys: readonly string[],
  ): Promise<Map<string, AgreementVersionEntity>> {
    return this.agreementsRepository.findLatestForKeys(manager, keys);
  }

  /**
   * Links one agreement to one onboarding as `pending`, recording `agreement.linked` when the
   * link did not already exist, and reports whether it did.
   *
   * Writes on the caller's manager: the link and its audit row belong to whichever transaction
   * created the onboarding or served the request. Notifying is deliberately left to the caller,
   * which enqueues after its own commit for the same reason `publish` does.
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

  /**
   * Links the new version to every onboarding behind it and returns what the publish now owes a
   * notification for. Only links this call actually created are returned: the insert skips a pair
   * already linked, and notifying on one of those would tell a client twice about an agreement it
   * was already told it owes.
   */
  private async linkOnboardingsBehind(
    manager: EntityManager,
    agreement: AgreementVersionEntity,
  ): Promise<PendingAgreementNotification[]> {
    const behind = await this.onboardingAgreementsRepository.findOnboardingsBelowVersion(
      manager,
      agreement,
    );

    if (behind.length === 0) {
      return [];
    }

    const links = await this.onboardingAgreementsRepository.createPendingLinks(
      manager,
      agreement,
      behind.map((onboarding) => onboarding.onboardingId),
    );
    const createdIds = new Set(
      links.filter((link) => link.created).map((link) => link.onboardingId),
    );

    if (createdIds.size === 0) {
      return [];
    }

    const onboardings = await this.onboardingAgreementsRepository.findOnboardings(manager, [
      ...createdIds,
    ]);
    const onboardingsById = new Map(onboardings.map((onboarding) => [onboarding.id, onboarding]));
    const notifications: PendingAgreementNotification[] = [];

    for (const behindOnboarding of behind) {
      const onboarding = onboardingsById.get(behindOnboarding.onboardingId);

      if (onboarding === undefined) {
        continue;
      }

      await this.logLink(manager, agreement, onboarding.id, 'version_published');
      notifications.push({
        onboarding,
        previousAcceptedVersion: behindOnboarding.acceptedVersion,
      });
    }

    return notifications;
  }

  /**
   * Enqueues one notification per link the publish created, after its transaction has committed.
   *
   * Each event goes to the notify webhook of the onboarding's *own* workflow revision - a publish
   * has no workflow of its own - so the revisions are resolved once each rather than once per
   * onboarding. A revision that can no longer be loaded costs that onboarding its notification
   * and nothing else: the link is already committed and the version is published either way.
   */
  private async notifyPending(
    agreement: AgreementVersionEntity,
    notifications: readonly PendingAgreementNotification[],
  ): Promise<void> {
    const workflows = new Map<string, Workflow | undefined>();

    for (const notification of notifications) {
      const { onboarding } = notification;
      const revision = onboarding.workflowVersionId;

      if (!workflows.has(revision)) {
        workflows.set(revision, await this.findWorkflow(onboarding));
      }

      const workflow = workflows.get(revision);

      if (workflow === undefined) {
        continue;
      }

      await this.webhookService.notifyAgreementPending(
        onboarding,
        workflow,
        agreement,
        notification.previousAcceptedVersion,
      );
    }
  }

  private async getFamily(key: string): Promise<AgreementEntity> {
    const family = await this.agreementsRepository.findFamilyByKey(this.dataSource.manager, key);

    if (family === undefined) {
      throw new AgreementFamilyNotFoundException();
    }

    return family;
  }

  private async findWorkflow(onboarding: AgreementFanOutOnboarding): Promise<Workflow | undefined> {
    return this.workflowRegistryService.getByVersionId(onboarding.workflowVersionId).catch(() => {
      this.logger.warn(
        `AGREEMENT_NOTIFICATION_SUPPRESSED onboardingId=${onboarding.id} reason=workflow_unavailable workflowId=${onboarding.getWorkflowKey()} workflowVersion=${onboarding.getWorkflowVersionNumber()}`,
      );

      return undefined;
    });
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
