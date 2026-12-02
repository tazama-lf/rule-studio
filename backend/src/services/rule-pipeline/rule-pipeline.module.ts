import { Module } from '@nestjs/common';
import { FeatureFlagsService } from '../../common/feature-flags/feature-flags.service';
import { QueuesModule } from '../../queues/queues.module';
import { RulesModule } from '../rules/rules.module';
import { type ArtifactProfile, loadArtifactProfile } from './artifact-profile';
import { RulePipelineBuildsService } from './rule-pipeline-builds.service';
import { RulePipelineController } from './rule-pipeline.controller';
import { RulePipelineProcessor } from './rule-pipeline.processor';
import { ARTIFACT_PROFILE } from './rule-pipeline.types';
import { RuleTestEnvs } from './rule-test-env';

@Module({
  imports: [QueuesModule, RulesModule],
  controllers: [RulePipelineController],
  providers: [
    { provide: ARTIFACT_PROFILE, useFactory: () => loadArtifactProfile() },
    {
      provide: RuleTestEnvs,
      useFactory: (profile: ArtifactProfile, features: FeatureFlagsService) =>
        new RuleTestEnvs(profile.testEnv, profile.image, features.isRulePipelineEnabled()),
      inject: [ARTIFACT_PROFILE, FeatureFlagsService],
    },
    RulePipelineBuildsService,
    RulePipelineProcessor,
  ],
})
export class RulePipelineModule {}
