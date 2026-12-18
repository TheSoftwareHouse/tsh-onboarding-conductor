import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AgreementsModule } from '../agreements/agreements.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { BusinessesModule } from '../businesses/businesses.module';
import { ConnectorsModule } from '../connectors/connectors.module';
import { CustomersModule } from '../customers/customers.module';
import { OrganizationSettingsModule } from '../organization-settings/organization-settings.module';
import { OrganizationsModule } from '../organizations/organizations.module';
import { StorageModule } from '../storage/storage.module';
import { WebhookModule } from '../webhook/webhook.module';
import { WorkflowsModule } from '../workflows/workflows.module';
import { DocumentUploadService } from './document-upload.service';
import { OnboardingDocumentEntity } from './entity/onboarding-document.entity';
import { OnboardingEntity } from './entity/onboarding.entity';
import { LocalRecordDropService } from './local-record-drop.service';
import { OnboardingDocumentsRepository } from './onboarding-documents.repository';
import { OnboardingResultService } from './onboarding-result.service';
import { OnboardingStateService } from './onboarding-state.service';
import { OnboardingTransitionsService } from './onboarding-transitions.service';
import { OnboardingsController } from './onboardings.controller';
import { OnboardingsExportService } from './onboardings-export.service';
import { OnboardingsRepository } from './onboardings.repository';
import { OnboardingsService } from './onboardings.service';
import { PendingConnectorReconcileService } from './pending-connector-reconcile.service';
import { VerificationDetailService } from './verification-detail.service';
import { UnsupportedManualReviewActionPipe } from './transport/unsupported-manual-review-action.pipe';

@Module({
  imports: [
    // Deferred like `WebhookModule` below, and for the same ring: this module imports
    // `AgreementsModule`, which imports `WebhookModule`, which imports this one back. Whichever
    // of the three a bootstrap reaches first leaves one of the others still half-evaluated, so
    // the class reference has to be read lazily rather than at decorator-evaluation time.
    forwardRef(() => AgreementsModule),
    AuditModule,
    AuthModule,
    WorkflowsModule,
    BusinessesModule,
    ConnectorsModule,
    CustomersModule,
    OrganizationsModule,
    OrganizationSettingsModule,
    StorageModule,
    forwardRef(() => WebhookModule),
    TypeOrmModule.forFeature([OnboardingEntity, OnboardingDocumentEntity]),
  ],
  controllers: [OnboardingsController],
  providers: [
    OnboardingsRepository,
    OnboardingDocumentsRepository,
    OnboardingsService,
    LocalRecordDropService,
    OnboardingsExportService,
    OnboardingStateService,
    OnboardingResultService,
    VerificationDetailService,
    OnboardingTransitionsService,
    DocumentUploadService,
    PendingConnectorReconcileService,
    UnsupportedManualReviewActionPipe,
  ],
  exports: [OnboardingsService],
})
export class OnboardingsModule {}
