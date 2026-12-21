import {
  createParamDecorator,
  Injectable,
  type ExecutionContext,
  type PipeTransform,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import type { AdminAuthenticatedRequest } from './admin-session.guard';

const sessionOrganization = createParamDecorator(
  (_data: unknown, context: ExecutionContext): string | null =>
    context.switchToHttp().getRequest<AdminAuthenticatedRequest>().adminSession
      ?.activeOrganizationId ?? null,
);

/** Settles the session's active organization, falling back to the default one when there is none. */
@Injectable()
export class AdminOrganizationPipe implements PipeTransform<string | null, Promise<string>> {
  constructor(
    private readonly dataSource: DataSource,
    private readonly organizationsRepository: OrganizationsRepository,
  ) {}

  async transform(activeOrganizationId: string | null): Promise<string> {
    return (
      activeOrganizationId ??
      (await this.organizationsRepository.getDefaultId(this.dataSource.manager))
    );
  }
}

/**
 * The organization an admin request acts on: the session's active organization, else the default
 * one (a superadmin with none selected, or `ADMIN_AUTH_ENABLED=false`, which sets no session).
 * Always a string. The controller's module must import `OrganizationsModule`.
 */
export const AdminOrganization = (): ParameterDecorator =>
  sessionOrganization(undefined, AdminOrganizationPipe);
