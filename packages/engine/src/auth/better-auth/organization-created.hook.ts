import { Logger } from '@nestjs/common';
import type { OrganizationCreatedListeners } from '../organization-created-listeners';

const logger = new Logger('BetterAuth');

/**
 * Runs after better-auth has committed the organisation, so a failure cannot undo it. It is
 * logged and the creation stands: the next boot publishes into every organisation again.
 */
export async function runOrganizationCreatedListeners(
  organizationId: string,
  listeners: OrganizationCreatedListeners,
): Promise<void> {
  const failures = await listeners.notify(organizationId);

  for (const failure of failures) {
    logger.error(
      `ORGANIZATION_CREATED_LISTENER_FAILED organizationId=${JSON.stringify(organizationId)} reason=${JSON.stringify(
        failure instanceof Error ? failure.message : 'unknown',
      )}`,
    );
  }
}
