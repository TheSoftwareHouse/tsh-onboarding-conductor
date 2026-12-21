import { Injectable } from '@nestjs/common';

export interface OrganizationCreatedListener {
  onOrganizationCreated(organizationId: string): Promise<void>;
}

/**
 * Lets a feature react to a new organisation without the auth module importing it: the feature
 * modules already import `AuthModule`, so they register here instead of the other way round.
 */
@Injectable()
export class OrganizationCreatedListeners {
  private readonly listeners: OrganizationCreatedListener[] = [];

  register(listener: OrganizationCreatedListener): void {
    this.listeners.push(listener);
  }

  /** Runs every listener to the end; the failures come back for the caller to report. */
  async notify(organizationId: string): Promise<unknown[]> {
    const results = await Promise.allSettled(
      this.listeners.map((listener) => listener.onOrganizationCreated(organizationId)),
    );

    return results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  }
}
