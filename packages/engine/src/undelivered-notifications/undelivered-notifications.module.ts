import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationSettingsModule } from '../organization-settings/organization-settings.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { WebhookModule } from '../webhook/webhook.module';
import { AdminUndeliveredNotificationsController } from './admin-undelivered-notifications.controller';
import { UndeliveredNotificationsController } from './undelivered-notifications.controller';
import { UndeliveredNotificationsService } from './undelivered-notifications.service';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    OrganizationSettingsModule,
    OrganizationsModule,
    WebhookModule,
  ],
  controllers: [UndeliveredNotificationsController, AdminUndeliveredNotificationsController],
  providers: [UndeliveredNotificationsService],
})
export class UndeliveredNotificationsModule {}
