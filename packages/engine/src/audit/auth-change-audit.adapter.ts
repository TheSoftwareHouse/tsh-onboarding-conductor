import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthChangeAuditPort, AuthChangeEvent } from '../auth/auth-change-audit.port';
import { AuditService } from './audit.service';

/** Writes the user changes better-auth reports into the audit log. */
@Injectable()
export class AuthChangeAuditAdapter implements AuthChangeAuditPort {
  constructor(
    private readonly auditService: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  async record(event: AuthChangeEvent | AuthChangeEvent[]): Promise<void> {
    await this.auditService.logAuthChange(this.dataSource, event);
  }
}
