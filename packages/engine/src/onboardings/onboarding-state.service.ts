import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { WorkflowRegistryService } from '../workflows/workflow-registry.service';
import { OnboardingStateResponseDto } from './dto/onboarding-state.response.dto';
import { OnboardingNotFoundException } from './errors/onboarding-not-found.exception';
import { OnboardingsRepository } from './onboardings.repository';

@Injectable()
export class OnboardingStateService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly onboardingsRepository: OnboardingsRepository,
    private readonly workflowRegistryService: WorkflowRegistryService,
  ) {}

  async getState(
    onboardingId: string,
    /** `null` is an unscoped call: the guard lets it through only with `ADMIN_AUTH_ENABLED=false`. */
    organizationId: string | null,
  ): Promise<OnboardingStateResponseDto> {
    const onboarding = await this.onboardingsRepository.findById(
      this.dataSource.manager,
      onboardingId,
    );

    // Another organization's onboarding answers as an unknown id, so its existence is not revealed.
    if (!onboarding || (organizationId != null && onboarding.organizationId !== organizationId)) {
      throw new OnboardingNotFoundException();
    }

    const workflow = await this.workflowRegistryService.getByVersionId(
      onboarding.workflowVersionId,
    );
    const step = workflow.findStepDescription(onboarding.currentStep, onboarding.context);

    return {
      onboardingId: onboarding.id,
      workflowId: onboarding.getWorkflowKey(),
      workflowVersion: onboarding.getWorkflowVersionNumber(),
      status: onboarding.status,
      currentStep: onboarding.currentStep,
      terminal: step === undefined,
      rejectionReason: onboarding.rejectionReason,
      step: step ?? null,
    };
  }
}
