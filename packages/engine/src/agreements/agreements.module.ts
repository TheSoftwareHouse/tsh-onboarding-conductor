import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { OnboardingAgreementStatusView } from '../onboardings/entity/onboarding-agreement-status.view';
import { OnboardingAgreementEntity } from '../onboardings/entity/onboarding-agreement.entity';
import { OnboardingAgreementsRepository } from '../onboardings/onboarding-agreements.repository';
import { WorkflowsModule } from '../workflows/workflows.module';
import { AgreementKeyCatalogModule } from './agreement-key-catalog.module';
import { AgreementsController } from './agreements.controller';
import { AgreementsService } from './agreements.service';

@Module({
  imports: [
    AgreementKeyCatalogModule,
    AuditModule,
    AuthModule,
    OrganizationsModule,
    WorkflowsModule,
    // `autoLoadEntities` only picks up what a `forFeature` names: the links and the view the derived
    // status is read from here, the families and their versions in `AgreementKeyCatalogModule`.
    TypeOrmModule.forFeature([OnboardingAgreementEntity, OnboardingAgreementStatusView]),
  ],
  controllers: [AgreementsController],
  providers: [OnboardingAgreementsRepository, AgreementsService],
  exports: [AgreementsService, OnboardingAgreementsRepository],
})
export class AgreementsModule {}
