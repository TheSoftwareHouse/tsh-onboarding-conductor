import { Injectable, OnModuleInit } from '@nestjs/common';
import { OrganizationCreatedListeners } from '../auth/organization-created-listeners';
import { WorkflowRegistryService } from './workflow-registry.service';

/** Publishes the workflow files into an organisation created after boot (ADR 0077). */
@Injectable()
export class OrganizationFilesListener implements OnModuleInit {
  constructor(
    private readonly listeners: OrganizationCreatedListeners,
    private readonly registry: WorkflowRegistryService,
  ) {}

  onModuleInit(): void {
    this.listeners.register({
      onOrganizationCreated: (organizationId) => this.registry.publishFilesInto(organizationId),
    });
  }
}
