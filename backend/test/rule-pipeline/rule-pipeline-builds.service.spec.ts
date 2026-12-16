import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const mockRun = jest.fn<(target: unknown) => Promise<unknown>>();
jest.mock('../../src/services/rule-pipeline/rule-runs', () => ({
  ...jest.requireActual<object>('../../src/services/rule-pipeline/rule-runs'),
  RuleRunner: jest.fn().mockImplementation(() => ({ run: mockRun })),
}));

import type { FeatureFlagsService } from '../../src/common/feature-flags/feature-flags.service';
import type { AuthenticatedUser } from '../../src/services/auth/auth.types';
import type { RulesService } from '../../src/services/rules/rules.service';
import { loadArtifactProfile } from '../../src/services/rule-pipeline/artifact-profile';
import { RulePipelineBuildsService } from '../../src/services/rule-pipeline/rule-pipeline-builds.service';
import type { RuleBuildJobResult } from '../../src/services/rule-pipeline/rule-pipeline.types';
import { RuleRunner } from '../../src/services/rule-pipeline/rule-runs';
import type { TazamaEndpoints } from '../../src/services/rule-pipeline/rule-runs';
import type { RuleTestEnvs } from '../../src/services/rule-pipeline/rule-test-env';

const b64 = (s: string): string => Buffer.from(s).toString('base64');
const user = { userId: 'u1', tenantId: 'DEFAULT', actorEmail: 'trs-editor@tazama.org' } as unknown as AuthenticatedUser;

const getRuleById = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const getRuleFlow = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const getRuleConfiguration = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const rules = { getRuleById, getRuleFlow, getRuleConfiguration } as unknown as RulesService;
const ruleConfig = { id: 'amount102@1.0.0', cfg: '1.0.0', config: { bands: [{ subRuleRef: '.01' }] } };
const target = { ruleId: 'amount102', version: '1.0.0', tenantId: 'DEFAULT', txtp: 'pacs.002.001.12', config: ruleConfig };

const savedCode = { ruleCode: 'export const rule = 1;', testCode: 'test("x", () => {});' };

interface FakeJob {
  id: string;
  data: Record<string, unknown> & { ruleDbId: number; source: { ruleId: string; version: string; tenantId?: string } };
  timestamp: number;
  finishedOn?: number;
  progress?: unknown;
  failedReason?: string;
  returnvalue?: RuleBuildJobResult;
  state: string;
  getState: () => Promise<string>;
}
let jobs: FakeJob[];
const job = (over: Omit<Partial<FakeJob>, 'data'> & { data?: Partial<FakeJob['data']> }): FakeJob => {
  const j: FakeJob = {
    id: String(jobs.length + 1),
    timestamp: 1_000 + jobs.length,
    state: 'waiting',
    ...over,
    data: { ruleDbId: 50, ruleConfigId: 'amount102@1.0.0', source: { ruleId: 'amount102', version: '1.0.0', ...savedCode }, ...over.data },
    getState: async () => j.state,
  };
  jobs.push(j);
  return j;
};
const queue = {
  add: jest.fn<(name: string, data: FakeJob['data']) => Promise<FakeJob>>(),
  getJob: jest.fn<(id: string) => Promise<FakeJob | undefined>>(),
  getJobs: jest.fn<() => Promise<FakeJob[]>>(),
};

const result = (over: Partial<RuleBuildJobResult['build']> = {}): RuleBuildJobResult => ({
  build: {
    ruleId: 'amount102',
    version: '1.0.0',
    tests: { total: 4, passed: 4, failed: 0, success: true, coverageThresholdMet: false },
    durationsMs: { test: 3000 },
    package: { file: 'tazama-lf-rule-amount102-1.0.0.tgz', integrity: 'sha512-abc', shasum: 'def', size: 3 },
    image: { ref: 'localhost:5000/tazama/rule-amount102:1.0.0', id: 'sha256:img', digest: 'sha256:man' },
    gitRepo: 'http://gitea/tazama-rules/rule-amount102',
    ...over,
  },
  reportHtml: '<html>report</html>',
  packageTgz: b64('tgz'),
});

const baseEnv = { IMAGE_REGISTRY: 'localhost:5000', IMAGE_NAMESPACE: 'tazama', RULE_GIT_KIND: 'gitea', RULE_GIT_API_URL: 'http://gitea:3000', RULE_GIT_TOKEN: 'secret' };

const env: TazamaEndpoints = { tmsUrl: 'http://host:32001', natsUtilsUrl: 'http://host:32002', evaluation: jest.fn<TazamaEndpoints['evaluation']>() };
const testEnvs = { run: jest.fn<(target: unknown, image: string, work: (env: TazamaEndpoints) => Promise<unknown>) => Promise<unknown>>() };
const pinned = 'localhost:5000/tazama/rule-amount102@sha256:man';

function service(enabled = true, profileEnv: NodeJS.ProcessEnv = baseEnv) {
  const features = { isRulePipelineEnabled: () => enabled } as unknown as FeatureFlagsService;
  return new RulePipelineBuildsService(queue as never, loadArtifactProfile(profileEnv), rules, features, testEnvs as unknown as RuleTestEnvs);
}

describe('RulePipelineBuildsService', () => {
  beforeEach(() => {
    jobs = [];
    jest.clearAllMocks();
    (RuleRunner as unknown as jest.Mock).mockImplementation(() => ({ run: mockRun }));
    testEnvs.run.mockImplementation(async (_target, _image, work) => await work(env));
    queue.add.mockImplementation(async (_name, data) => job({ data }));
    queue.getJob.mockImplementation(async (id) => jobs.find((j) => j.id === id));
    queue.getJobs.mockImplementation(async () => jobs);
    getRuleById.mockResolvedValue({ id: 50, rule_config_id: 'Amount102@1.0.0', txtp: 'pacs.002.001.12' });
    getRuleConfiguration.mockResolvedValue({ configuration: ruleConfig });
    getRuleFlow.mockResolvedValue({ status: 'ok', result: { ts_file_base64_rule_builder: b64('export const rule = 1;'), ts_file_base64_test_case: `data:application/typescript;base64,${b64('test("x", () => {});')}` } });
  });

  it('refuses every call when the pipeline is switched off', async () => {
    const s = service(false);
    await expect(s.start(50, user)).rejects.toThrow(ServiceUnavailableException);
    await expect(s.get('1', user)).rejects.toThrow(ServiceUnavailableException);
    await expect(s.latest(50, user)).rejects.toThrow(ServiceUnavailableException);
    await expect(s.latestRuns(50, user)).rejects.toThrow(ServiceUnavailableException);
    await expect(s.run(50, user)).rejects.toThrow(ServiceUnavailableException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it("queues the rule's current code and tests, read through RulesService with the flow permission", async () => {
    const view = await service().start(50, user);

    expect(getRuleFlow).toHaveBeenCalledWith('50', user, 'GET /rules/api/:ruleId/flow');
    expect(getRuleConfiguration).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith('build', {
      ruleDbId: 50,
      ruleConfigId: 'Amount102@1.0.0',
      source: { ruleId: 'amount102', version: '1.0.0', ruleCode: 'export const rule = 1;', testCode: 'test("x", () => {});', tenantId: 'DEFAULT' },
      requestedBy: 'trs-editor@tazama.org',
    });
    expect(view).toMatchObject({ buildId: '1', ruleId: 'amount102', version: '1.0.0', status: 'queued', hasReport: false });
  });

  it('rejects rules without a config, without generated code, or with an unusable id', async () => {
    getRuleById.mockResolvedValueOnce({ id: 50, rule_config_id: undefined });
    await expect(service().start(50, user)).rejects.toThrow('has no rule config');

    getRuleFlow.mockResolvedValueOnce({ result: { ts_file_base64_rule_builder: b64('x') } });
    await expect(service().start(50, user)).rejects.toThrow('no generated unit tests');

    getRuleById.mockResolvedValueOnce({ id: 50, rule_config_id: 'bad id@1.0.0' });
    await expect(service().start(50, user)).rejects.toThrow(BadRequestException);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('reports running builds with their current stage, and broken ones with the reason', async () => {
    job({ state: 'active', progress: { stage: 'test' } });
    job({ state: 'failed', failedReason: '[rule-amount102@1.0.0] npm ci failed (exit 1)' });

    await expect(service().get('1', user)).resolves.toMatchObject({ status: 'running', stage: 'test', hasReport: false });
    await expect(service().get('2', user)).resolves.toMatchObject({ status: 'error', error: '[rule-amount102@1.0.0] npm ci failed (exit 1)' });
  });

  it('offers the tests, the report and the package of a running build as soon as they exist', async () => {
    const tests = { total: 13, passed: 13, failed: 0, success: true, coverageThresholdMet: true };
    const pkg = { file: 'tazama-lf-rule-amount102-1.0.0.tgz', integrity: 'sha512-abc', shasum: 'def', size: 3 };
    job({ state: 'active', progress: { stage: 'image', tests, reportHtml: '<html>early</html>', package: pkg, packageTgz: b64('tgz') } });

    const view = await service().get('1', user);
    expect(view).toMatchObject({ status: 'running', stage: 'image', tests, package: pkg, hasReport: true });
    expect(JSON.stringify(view)).not.toContain('<html>');
    expect(JSON.stringify(view)).not.toContain(b64('tgz'));
    await expect(service().report('1', user)).resolves.toBe('<html>early</html>');
    await expect(service().package('1', user)).resolves.toEqual({ file: pkg.file, integrity: pkg.integrity, data: Buffer.from('tgz') });
  });

  it('marks completed builds passed or failed (tests), without the package bytes', async () => {
    job({ state: 'completed', finishedOn: 2_000, returnvalue: result() });
    job({ state: 'completed', returnvalue: result({ tests: { total: 13, passed: 4, failed: 9, success: false, coverageThresholdMet: false }, package: undefined, image: undefined }) });

    const passed = await service().get('1', user);
    expect(passed).toMatchObject({ status: 'passed', hasReport: true, package: { integrity: 'sha512-abc' }, image: { digest: 'sha256:man' }, gitRepo: expect.any(String) });
    expect(JSON.stringify(passed)).not.toContain(b64('tgz'));
    await expect(service().get('2', user)).resolves.toMatchObject({ status: 'failed', tests: { failed: 9 } });
  });

  it('shows a broken build with the stage it broke at, its tests, report and source', async () => {
    job({ state: 'completed', returnvalue: { ...result({ package: undefined, image: undefined }), error: '[rule-021@4.0.0] npm build failed (exit 2)', failedStage: 'package' } });

    await expect(service().get('1', user)).resolves.toMatchObject({
      status: 'error',
      stage: 'package',
      error: '[rule-021@4.0.0] npm build failed (exit 2)',
      tests: { passed: 4 },
      hasReport: true,
      gitRepo: 'http://gitea/tazama-rules/rule-amount102',
    });
  });

  it('serves the report and the package of a finished build', async () => {
    job({ state: 'completed', returnvalue: result() });
    job({ state: 'completed', returnvalue: { ...result({ package: undefined }), reportHtml: undefined, packageTgz: undefined } });

    await expect(service().report('1', user)).resolves.toBe('<html>report</html>');
    await expect(service().package('1', user)).resolves.toEqual({ file: 'tazama-lf-rule-amount102-1.0.0.tgz', integrity: 'sha512-abc', data: Buffer.from('tgz') });
    await expect(service().report('2', user)).rejects.toThrow(NotFoundException);
    await expect(service().package('2', user)).rejects.toThrow(NotFoundException);
    await expect(service().get('99', user)).rejects.toThrow('Build 99 not found');
  });

  it("reads only builds of the user's tenant and of rules the user may open", async () => {
    job({ state: 'completed', returnvalue: result() });
    job({ state: 'completed', data: { source: { ruleId: 'amount102', version: '1.0.0', tenantId: 'tenant-2' } }, returnvalue: result() });

    await expect(service().get('2', user)).rejects.toThrow('Build 2 not found');
    await expect(service().report('2', user)).rejects.toThrow(NotFoundException);
    await expect(service().package('2', user)).rejects.toThrow(NotFoundException);
    await expect(service().latest(50, user)).resolves.toMatchObject({ buildId: '1' });
    expect(getRuleById).toHaveBeenCalledWith(50, user);

    getRuleById.mockRejectedValue(new ForbiddenException('Not authorized to access this rule'));
    await expect(service().get('1', user)).rejects.toThrow(ForbiddenException);
    await expect(service().latest(50, user)).rejects.toThrow(ForbiddenException);
  });

  it("finds a rule's most recent build", async () => {
    job({ state: 'completed', returnvalue: result() });
    job({ state: 'completed', data: { ruleDbId: 51 }, returnvalue: result() });
    job({ state: 'active', progress: { stage: 'image' } });

    await expect(service().latest(50, user)).resolves.toMatchObject({ buildId: '3', status: 'running' });
    await expect(service().latest(52, user)).resolves.toBeUndefined();
  });

  it("runs the latest passed build in a test Tazama, returns both results and keeps them for this user only", async () => {
    const s = service();
    const e2e = { kind: 'e2e', ok: true, msgId: 'm1', ranAt: 't', tookMs: 1200, result: { subRuleRef: '.x01' } };
    const rule = { kind: 'rule', ok: true, msgId: 'm1', ranAt: 't', tookMs: 20, result: { subRuleRef: '.x01' } };
    job({ state: 'completed', returnvalue: result() });
    mockRun.mockResolvedValue({ e2e, rule });
    await expect(s.latestRuns(50, user)).resolves.toEqual({});

    await expect(s.run(50, user)).resolves.toEqual({ e2e, rule });
    expect(testEnvs.run).toHaveBeenCalledWith(target, pinned, expect.any(Function));
    expect(RuleRunner).toHaveBeenCalledWith(env);
    expect(mockRun).toHaveBeenCalledWith(target);
    await expect(s.latestRuns(50, user)).resolves.toEqual({ e2e, rule });
    await expect(s.latestRuns(50, { ...user, userId: 'u2' } as AuthenticatedUser)).resolves.toEqual({});
    expect(getRuleById).toHaveBeenLastCalledWith(50, { ...user, userId: 'u2' });
  });

  it('reports a run whose test Tazama or end-to-end part fails in both results', async () => {
    const s = service();
    job({ state: 'completed', returnvalue: result() });
    testEnvs.run.mockRejectedValueOnce(new Error('2 test environments are running; try again in a minute'));

    const runs = await s.run(50, user);
    expect(runs.e2e).toMatchObject({ kind: 'e2e', ok: false, error: '2 test environments are running; try again in a minute' });
    expect(runs.rule).toMatchObject({ kind: 'rule', ok: false, error: expect.stringContaining('Not run, because the end-to-end run failed: 2 test environments') });
    expect(mockRun).not.toHaveBeenCalled();

    mockRun.mockRejectedValueOnce(new Error('No evaluation for m1 within 60 s'));
    await expect(s.run(50, user)).resolves.toMatchObject({ e2e: { ok: false, error: 'No evaluation for m1 within 60 s' }, rule: { ok: false } });
    await expect(s.latestRuns(50, user)).resolves.toMatchObject({ e2e: { error: 'No evaluation for m1 within 60 s' } });
  });

  it('fails a run if the rule code or its tests are saved while it runs', async () => {
    const s = service();
    const ok = { ok: true, msgId: 'm1', ranAt: 't', tookMs: 20, result: { subRuleRef: '.01' } };
    job({ state: 'completed', returnvalue: result() });
    mockRun.mockImplementationOnce(async () => {
      getRuleFlow.mockResolvedValue({ result: { ts_file_base64_rule_builder: b64('export const rule = 2;'), ts_file_base64_test_case: b64('test("x", () => {});') } });
      return { e2e: { kind: 'e2e', ...ok }, rule: { kind: 'rule', ...ok } };
    });

    const error = 'The rule code or its tests changed during the run; run Build & Test again.';
    await expect(s.run(50, user)).resolves.toMatchObject({ e2e: { ok: false, error }, rule: { ok: false, error } });
    await expect(s.latestRuns(50, user)).resolves.toMatchObject({ e2e: { ok: false, error } });
  });

  it('runs nothing without a passed, pushed build of the current version or a rule config', async () => {
    const s = service();
    const noBuild = { ok: false, error: 'There is no passed build with a pushed image to run; run Build & Test first.' };
    await expect(s.run(50, user)).resolves.toMatchObject({ e2e: noBuild });

    job({ state: 'completed', returnvalue: result({ image: { ref: 'localhost:5000/tazama/rule-amount102:1.0.0', id: 'sha256:img' } }) });
    await expect(s.run(50, user)).resolves.toMatchObject({ e2e: noBuild });

    job({ state: 'completed', data: { source: { ruleId: 'amount102', version: '0.9.0' } }, returnvalue: result() });
    await expect(s.run(50, user)).resolves.toMatchObject({ e2e: { ok: false, error: 'The last build is of amount102@0.9.0; run Build & Test for amount102@1.0.0 first.' } });

    job({ state: 'completed', data: { source: { ruleId: 'amount102', version: '1.0.0', ...savedCode, ruleCode: 'export const rule = 0;' } }, returnvalue: result() });
    await expect(s.run(50, user)).resolves.toMatchObject({ e2e: { ok: false, error: 'The rule code or its tests changed since the last build; run Build & Test first.' } });

    getRuleConfiguration.mockRejectedValueOnce(new Error('Configuration not found'));
    await expect(s.run(50, user)).rejects.toThrow('Rule config Amount102@1.0.0 was not found');
    expect(testEnvs.run).not.toHaveBeenCalled();
  });

  it('describes the configuration without credentials', () => {
    const config = service().config();

    expect(config).toEqual({
      enabled: true,
      npm: { source: 'public', registry: 'https://registry.npmjs.org', scopeRegistry: 'https://npm.pkg.github.com' },
      image: { build: true, registry: 'localhost:5000', namespace: 'tazama' },
      git: { kind: 'gitea', url: 'http://gitea:3000', owner: 'tazama-rules', branch: 'staging' },
    });
    expect(JSON.stringify(config)).not.toContain('secret');
  });
});
