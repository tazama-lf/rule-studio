import { Controller, Get, Header, HttpCode, Param, ParseIntPipe, Post, Res, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiProduces, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Audit } from '../../decorators/audit.decorator';
import { RequireAnyClaims, TazamaClaims } from '../../decorators/auth.decorator';
import { User } from '../../decorators/user.decorator';
import { TazamaAuthGuard } from '../../guards/tazama-auth.guard';
import type { AuthenticatedUser } from '../auth/auth.types';
import { RulePipelineBuildsService } from './rule-pipeline-builds.service';
import type { RuleBuildView, RulePipelineConfigView, RuleRuns } from './rule-pipeline.types';

@ApiTags('Rule Pipeline')
@ApiBearerAuth('JWT-auth')
@Controller('rule-pipeline')
@UseGuards(TazamaAuthGuard)
export class RulePipelineController {
  constructor(private readonly builds: RulePipelineBuildsService) {}

  @Get('/config')
  @RequireAnyClaims(TazamaClaims.EDITOR, TazamaClaims.APPROVER, TazamaClaims.PUBLISHER)
  @ApiOperation({
    summary: 'Pipeline configuration',
    description: 'Which npm source, image registry and git server builds use (no credentials).',
  })
  config(): RulePipelineConfigView {
    return this.builds.config();
  }

  @Post('/rules/:id/builds')
  @HttpCode(202)
  @Audit()
  @RequireAnyClaims(TazamaClaims.EDITOR)
  @ApiParam({ name: 'id', description: 'Numeric rule ID', example: 50, type: 'number' })
  @ApiOperation({
    summary: 'Build and test a rule',
    description:
      'Queues a build of the current code and tests of the rule: unit tests, npm package and, as configured, an image, a registry push ' +
      'and a copy of the source in git. Poll the returned build for progress.',
  })
  @ApiResponse({ status: 202, description: 'Build queued' })
  async start(@Param('id', ParseIntPipe) id: number, @User() user: AuthenticatedUser): Promise<RuleBuildView> {
    return await this.builds.start(id, user);
  }

  @Get('/rules/:id/runs')
  @RequireAnyClaims(TazamaClaims.EDITOR, TazamaClaims.APPROVER, TazamaClaims.PUBLISHER)
  @ApiParam({ name: 'id', description: 'Numeric rule ID', example: 50, type: 'number' })
  @ApiOperation({ summary: 'Latest run results', description: 'The latest rule and end-to-end results of this user for the rule.' })
  async runs(@Param('id', ParseIntPipe) id: number, @User() user: AuthenticatedUser): Promise<RuleRuns> {
    return await this.builds.latestRuns(id, user);
  }

  @Post('/rules/:id/runs')
  @HttpCode(200)
  @Audit()
  @RequireAnyClaims(TazamaClaims.EDITOR)
  @ApiParam({ name: 'id', description: 'Numeric rule ID', example: 50, type: 'number' })
  @ApiOperation({
    summary: 'Run the rule in a test Tazama',
    description:
      'Starts a test Tazama with only this rule, sends a new pacs.008 and pacs.002 through its TMS, replays the evaluated transaction ' +
      'straight to the rule, and returns both results. The test Tazama is removed right after.',
  })
  async run(@Param('id', ParseIntPipe) id: number, @User() user: AuthenticatedUser): Promise<RuleRuns> {
    return await this.builds.run(id, user);
  }

  @Get('/rules/:id/builds/latest')
  @RequireAnyClaims(TazamaClaims.EDITOR, TazamaClaims.APPROVER, TazamaClaims.PUBLISHER)
  @ApiParam({ name: 'id', description: 'Numeric rule ID', example: 50, type: 'number' })
  @ApiOperation({
    summary: 'Latest build of a rule',
    description: '`build` is null when the rule has not been built (or its result expired).',
  })
  async latest(@Param('id', ParseIntPipe) id: number, @User() user: AuthenticatedUser): Promise<{ build: RuleBuildView | null }> {
    return { build: (await this.builds.latest(id, user)) ?? null };
  }

  @Get('/builds/:buildId')
  @RequireAnyClaims(TazamaClaims.EDITOR, TazamaClaims.APPROVER, TazamaClaims.PUBLISHER)
  @ApiOperation({ summary: 'Build status and results' })
  async get(@Param('buildId') buildId: string, @User() user: AuthenticatedUser): Promise<RuleBuildView> {
    return await this.builds.get(buildId, user);
  }

  @Get('/builds/:buildId/report')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @RequireAnyClaims(TazamaClaims.EDITOR, TazamaClaims.APPROVER, TazamaClaims.PUBLISHER)
  @ApiProduces('text/html')
  @ApiOperation({ summary: 'HTML unit test report of a build' })
  async report(@Param('buildId') buildId: string, @User() user: AuthenticatedUser): Promise<string> {
    return await this.builds.report(buildId, user);
  }

  @Get('/builds/:buildId/package')
  @RequireAnyClaims(TazamaClaims.EDITOR, TazamaClaims.APPROVER, TazamaClaims.PUBLISHER)
  @ApiProduces('application/gzip')
  @ApiOperation({ summary: 'Download the rule package (.tgz)', description: 'Its SHA-512 is in the X-Package-Integrity header.' })
  async package(
    @Param('buildId') buildId: string,
    @User() user: AuthenticatedUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const pkg = await this.builds.package(buildId, user);
    res.setHeader('X-Package-Integrity', pkg.integrity);
    return new StreamableFile(pkg.data, {
      type: 'application/gzip',
      disposition: `attachment; filename="${pkg.file}"`,
      length: pkg.data.length,
    });
  }
}
