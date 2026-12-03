import type { DataSource } from 'typeorm';
import type { AuthChangeEvent } from '../auth/auth-change-audit.port';
import { AuditService } from './audit.service';
import { AuthChangeAuditAdapter } from './auth-change-audit.adapter';

describe('AuthChangeAuditAdapter', () => {
  const event: AuthChangeEvent = {
    action: 'auth.user_banned',
    actorId: 'operator-id',
    resourceType: 'operator',
    resourceId: 'target-user-id',
    metadata: { email: 'target@example.com' },
  };

  it('hands the event to the audit service with the data source', async () => {
    const auditService = { logAuthChange: jest.fn().mockResolvedValue(undefined) };
    const dataSource = {} as DataSource;
    const sut = new AuthChangeAuditAdapter(auditService as unknown as AuditService, dataSource);

    await sut.record(event);

    expect(auditService.logAuthChange).toHaveBeenCalledWith(dataSource, event);
  });

  it('lets a failed write reject so the caller can log it', async () => {
    const auditService = { logAuthChange: jest.fn().mockRejectedValue(new Error('db down')) };
    const sut = new AuthChangeAuditAdapter(
      auditService as unknown as AuditService,
      {} as DataSource,
    );

    await expect(sut.record(event)).rejects.toThrow('db down');
  });
});
