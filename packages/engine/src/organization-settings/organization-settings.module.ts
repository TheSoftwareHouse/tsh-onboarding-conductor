import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { OrganizationSettingsEntity } from './entity/organization-settings.entity';
import { OrganizationSettingsController } from './organization-settings.controller';
import { OrganizationSettingsRepository } from './organization-settings.repository';
import { OrganizationSettingsService } from './organization-settings.service';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    OrganizationsModule,
    TypeOrmModule.forFeature([OrganizationSettingsEntity]),
  ],
  controllers: [OrganizationSettingsController],
  providers: [OrganizationSettingsRepository, OrganizationSettingsService],
  exports: [OrganizationSettingsService],
})
export class OrganizationSettingsModule {}
