import { act, renderHook } from '@testing-library/react';
import toast from 'react-hot-toast';

const mockOpen = jest.fn();
jest.mock('../../../../../src/contexts/ModalContext', () => ({ useModal: () => ({ open: mockOpen }) }));
jest.mock('../../../../../src/utils/Common/storage', () => ({ getAuthToken: () => 'jwt' }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));

const mockStart = jest.fn();
const mockGetBuild = jest.fn();
const mockGetLatest = jest.fn((..._args: unknown[]) => ({ currentData: mockLatest }));
let mockConfig: unknown;
let mockLatest: unknown;
jest.mock('../../../../../src/redux/Api/RulePipeline', () => ({
    rulePipelineUrl: 'http://api/rule-pipeline',
    useGetPipelineConfigQuery: () => ({ data: mockConfig }),
    useGetLatestRuleBuildQuery: (...args: unknown[]) => mockGetLatest(...args),
    useStartRuleBuildMutation: () => [mockStart, { isLoading: false }],
    useGetRuleBuildQuery: (...args: unknown[]) => mockGetBuild(...args),
}));

import useRulePipelineController, { describeConfig, describeResult, describeStatus, formatDuration, STAGES, stageState, withBackendHost } from '../../../../../src/pages/RuleEditor/Simulation/RulePipeline/useRulePipelineController';
import type { RuleBuild, RulePipelineConfig } from '../../../../../src/redux/Api/RulePipeline';

const config: RulePipelineConfig = {
    enabled: true,
    npm: { source: 'mirror', registry: 'http://verdaccio:4873' },
    image: { build: true, registry: 'localhost:5055', namespace: 'tazama' },
    git: { kind: 'gitea', url: 'http://gitea:3000', owner: 'tazama-rules', branch: 'staging' },
};

const build = (over: Partial<RuleBuild> = {}): RuleBuild => ({
    buildId: '7', ruleDbId: 50, ruleConfigId: 'amount102@1.0.0', ruleId: 'amount102', version: '1.0.0',
    status: 'passed', createdAt: '2026-11-04T10:00:00Z', hasReport: true,
    tests: { total: 4, passed: 4, failed: 0, success: true, coverageThresholdMet: false },
    package: { file: 'tazama-lf-rule-amount102-1.0.0.tgz', integrity: 'sha512-abc', shasum: 'def', size: 10 },
    image: { ref: 'localhost:5055/tazama/default-rule-amount102:1.0.0', id: 'sha256:img', digest: 'sha256:man' },
    durationsMs: { git: 1, start: 1, install: 1, test: 1, package: 1, assemble: 1, image: 1, push: 1 },
    ...over,
});

describe('describeConfig', () => {
    it('summarises each store, including when one is not used', () => {
        expect(describeConfig(config)).toEqual(['npm: http://verdaccio:4873', 'image: api:5055/tazama', 'git: gitea tazama-rules (staging)']);
        expect(describeConfig({ ...config, npm: { source: 'offline', cache: '/data/npm-cache' } })[0]).toBe('npm: offline cache');
        expect(describeConfig({ ...config, npm: { source: 'public' } })[0]).toBe('npm: npmjs + GitHub Packages');
        expect(describeConfig({ ...config, image: { ...config.image, build: false }, git: { kind: 'none' } }).slice(1))
            .toEqual(['image: off (package only)', 'git: off']);
        expect(describeConfig(undefined)).toEqual([]);
    });

    it("shows the backend's local addresses with the host the browser reaches the backend at", () => {
        expect(describeConfig({ ...config, npm: { source: 'mirror', registry: 'http://host.docker.internal:4873' } })[0]).toBe('npm: http://api:4873');
        expect(withBackendHost('localhost:5055/tazama/rule-902:4.0.0', 'studio.example.org')).toBe('studio.example.org:5055/tazama/rule-902:4.0.0');
        expect(withBackendHost('127.0.0.1:5055/tazama', 'studio.example.org')).toBe('studio.example.org:5055/tazama');
        expect(withBackendHost('harbor.corp/tazama', 'studio.example.org')).toBe('harbor.corp/tazama');
        expect(withBackendHost('registry.localhost.example.org/team/rule-021:4.0.0', 'studio.example.org')).toBe('registry.localhost.example.org/team/rule-021:4.0.0');
        expect(withBackendHost('harbor.corp/localhost/rule-021', 'studio.example.org')).toBe('harbor.corp/localhost/rule-021');
    });
});

describe('stageState', () => {
    it('ends the build at the registry push', () => {
        expect(STAGES.at(-1)?.key).toBe('push');
        expect(STAGES.map((s) => s.key)).not.toContain('deploy');
    });

    it('marks stages before the current one done while a build runs', () => {
        const running = build({ status: 'running', stage: 'test', durationsMs: undefined });
        expect(stageState(running, 'install')).toBe('done');
        expect(stageState(running, 'test')).toBe('current');
        expect(stageState(running, 'image')).toBe('pending');
        expect(stageState(build({ status: 'queued', stage: undefined }), 'git')).toBe('pending');
    });

    it('marks the failed stage and the stages that did not run once a build finished', () => {
        const failed = build({ status: 'failed', durationsMs: { git: 1, start: 1, install: 1, test: 1 } });
        expect(stageState(failed, 'test')).toBe('failed');
        expect(stageState(failed, 'install')).toBe('done');
        expect(stageState(failed, 'package')).toBe('skipped');
        expect(stageState(build({ status: 'error', stage: 'push', durationsMs: { image: 1 } }), 'push')).toBe('failed');
        expect(stageState(build(), 'push')).toBe('done');
    });
});

describe('describeStatus', () => {
    it('explains every status', () => {
        expect(describeStatus(build({ status: 'queued' })).severity).toBe('info');
        expect(describeStatus(build({ status: 'running', stage: 'image' })).text).toBe('Image…');
        expect(describeStatus(build()).severity).toBe('success');
        expect(describeStatus(build({ status: 'failed', tests: { total: 13, passed: 4, failed: 9, success: false, coverageThresholdMet: false } })).text)
            .toContain('9 of 13 unit tests failed');
        expect(describeStatus(build({ status: 'error', stage: 'push' })).text).toBe('The build stopped at Push.');
    });
});

describe('formatting', () => {
    it('formats durations and rule results', () => {
        expect(formatDuration(20)).toBe('20 ms');
        expect(formatDuration(1200)).toBe('1.2 s');
        expect(formatDuration(125_000)).toBe('2 min 5 s');
        expect(describeResult({ subRuleRef: '.x01', reason: 'Insufficient transaction history' })).toBe('.x01 · Insufficient transaction history');
        expect(describeResult({ subRuleRef: '.x01' }, 'from the rule config')).toBe('.x01 · from the rule config');
        expect(describeResult(undefined)).toBe('');
    });
});

describe('useRulePipelineController', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockConfig = config;
        mockLatest = { build: null };
        mockGetBuild.mockReturnValue({ currentData: undefined });
        mockGetLatest.mockImplementation(() => ({ currentData: mockLatest }));
    });

    it('shows the latest build of the rule when the tab opens', () => {
        mockLatest = { build: build() };
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build() : undefined }));

        const { result } = renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: true }));

        expect(mockGetBuild).toHaveBeenLastCalledWith('7', { skip: false, pollingInterval: 0 });
        expect(result.current.values.build?.buildId).toBe('7');
        expect(result.current.values.chips).toHaveLength(3);
    });

    it('starts a build and polls it until it finishes, then says how it went', async () => {
        mockStart.mockReturnValue({ unwrap: () => Promise.resolve(build({ buildId: '8', status: 'queued' })) });
        let current: RuleBuild | undefined;
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? current : undefined }));
        const { result, rerender } = renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: true }));

        current = build({ buildId: '8', status: 'queued' });
        await act(async () => { await result.current.functions.handleBuild(); });
        mockLatest = { build: current };
        rerender();

        expect(mockStart).toHaveBeenCalledWith(50);
        expect(mockGetBuild).toHaveBeenLastCalledWith('8', { skip: false, pollingInterval: 2000 });

        current = build({ buildId: '8', status: 'running', stage: 'image' });
        rerender();
        expect(result.current.values.running).toBe(true);

        current = build({ buildId: '8' });
        rerender();
        expect(toast.success).toHaveBeenCalledWith('All tests passed and every requested step worked.');
        expect(mockGetBuild).toHaveBeenLastCalledWith('8', { skip: false, pollingInterval: 0 });
    });

    it('stops polling a started build whose first answer is already final', async () => {
        mockStart.mockReturnValue({ unwrap: () => Promise.resolve(build({ buildId: '8', status: 'queued' })) });
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build({ buildId: id, status: 'failed' }) : undefined }));
        const { result, rerender } = renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: true }));

        await act(async () => { await result.current.functions.handleBuild(); });
        mockLatest = { build: build({ buildId: '8', status: 'failed' }) };
        rerender();

        expect(mockGetBuild).toHaveBeenLastCalledWith('8', { skip: false, pollingInterval: 0 });
    });

    it('follows the latest build of the rule instead of keeping a cached one', () => {
        mockLatest = { build: build({ buildId: '7' }) };
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build({ buildId: id }) : undefined }));
        const { result, rerender } = renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: true }));
        expect(result.current.values.build?.buildId).toBe('7');

        mockLatest = { build: build({ buildId: '8' }) };
        rerender();
        expect(result.current.values.build?.buildId).toBe('8');
    });

    it("shows the other rule's latest build when the rule changes, without reporting the build it leaves", async () => {
        mockStart.mockReturnValue({ unwrap: () => Promise.resolve(build({ buildId: '8', status: 'queued' })) });
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id === '8' ? build({ buildId: '8', status: 'running' }) : id ? build({ buildId: id }) : undefined }));
        const { result, rerender } = renderHook(({ ruleId }) => useRulePipelineController({ ruleId, canBuild: true }), { initialProps: { ruleId: 50 } });
        await act(async () => { await result.current.functions.handleBuild(); });
        mockLatest = { build: build({ buildId: '8', status: 'running' }) };
        rerender({ ruleId: 50 });
        expect(result.current.values.build?.buildId).toBe('8');

        mockLatest = { build: build({ buildId: '9', ruleDbId: 51 }) };
        rerender({ ruleId: 51 });
        expect(result.current.values.build?.buildId).toBe('9');
        expect(toast.success).not.toHaveBeenCalled();
    });

    it('shows the newest build when returning to a rule, even one started elsewhere', async () => {
        mockStart.mockReturnValue({ unwrap: () => Promise.resolve(build({ buildId: '8', status: 'queued' })) });
        const latestOf: Record<number, unknown> = { 50: { build: null }, 51: { build: build({ buildId: '9', ruleDbId: 51 }) } };
        mockGetLatest.mockImplementation((ruleId: unknown) => ({ currentData: latestOf[ruleId as number] }));
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build({ buildId: id }) : undefined }));
        const { result, rerender } = renderHook(({ ruleId }) => useRulePipelineController({ ruleId, canBuild: true }), { initialProps: { ruleId: 50 } });
        await act(async () => { await result.current.functions.handleBuild(); });
        latestOf[50] = { build: build({ buildId: '8' }) };
        rerender({ ruleId: 50 });
        expect(result.current.values.build?.buildId).toBe('8');

        rerender({ ruleId: 51 });
        expect(result.current.values.build?.buildId).toBe('9');
        latestOf[50] = { build: build({ buildId: '10' }) };
        rerender({ ruleId: 50 });
        expect(result.current.values.build?.buildId).toBe('10');
    });

    it("shows no build of the previous rule while the new rule's builds load", () => {
        mockLatest = { build: build({ buildId: '7' }) };
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build({ buildId: id }) : undefined }));
        const { result, rerender } = renderHook(({ ruleId }) => useRulePipelineController({ ruleId, canBuild: true }), { initialProps: { ruleId: 50 } });
        expect(result.current.values.build?.buildId).toBe('7');

        mockGetLatest.mockImplementation((ruleId: unknown) => (ruleId === 51 ? { data: mockLatest, currentData: undefined } : { currentData: mockLatest }));
        rerender({ ruleId: 51 });
        expect(result.current.values.build).toBeUndefined();

        mockLatest = { build: build({ buildId: '9', ruleDbId: 51 }) };
        mockGetLatest.mockImplementation(() => ({ currentData: mockLatest }));
        rerender({ ruleId: 51 });
        expect(result.current.values.build?.buildId).toBe('9');
    });

    it('opens the report and downloads the package with the user token', async () => {
        mockLatest = { build: build() };
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build() : undefined }));
        const fetchMock = jest.fn().mockResolvedValue({ ok: true, blob: () => Promise.resolve(new Blob(['tgz'])) });
        global.fetch = fetchMock as unknown as typeof fetch;
        URL.createObjectURL = jest.fn(() => 'blob:x');
        URL.revokeObjectURL = jest.fn();
        const { result } = renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: true }));

        act(() => { result.current.functions.handleReport(); });
        await act(async () => { await result.current.functions.handleDownload(); });

        expect(mockOpen).toHaveBeenCalledWith('Test Report', expect.anything(), null, { maxWidth: 'xl' });
        expect(fetchMock).toHaveBeenCalledWith('http://api/rule-pipeline/builds/7/package', { headers: { authorization: 'Bearer jwt' } });
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x');
    });

    it('reports a failed download', async () => {
        mockLatest = { build: build() };
        mockGetBuild.mockImplementation((id: string) => ({ currentData: id ? build() : undefined }));
        global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 }) as unknown as typeof fetch;
        const { result } = renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: true }));

        await act(async () => { await result.current.functions.handleDownload(); });

        expect(toast.error).toHaveBeenCalledWith('Failed to download the package');
    });

    it('lets nobody build without a rule id or the editor claim', () => {
        expect(renderHook(() => useRulePipelineController({ ruleId: undefined, canBuild: true })).result.current.values.canBuild).toBe(false);
        expect(renderHook(() => useRulePipelineController({ ruleId: 50, canBuild: false })).result.current.values.canBuild).toBe(false);
    });
});
