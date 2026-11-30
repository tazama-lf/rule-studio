import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import toast from 'react-hot-toast';

jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));

const mockRunRule = jest.fn();
const mockRunEndToEnd = jest.fn();
const mockStop = jest.fn();
const mockRefetch = jest.fn();
let mockTestEnv: unknown;
let mockStaleTestEnv: unknown;
let mockRunning = false;
jest.mock('../../../../../src/redux/Api/RulePipeline', () => ({
    useGetRuleTestEnvQuery: () => ({ data: mockStaleTestEnv ?? mockTestEnv, currentData: mockTestEnv, refetch: mockRefetch }),
    useRunRuleMutation: () => [mockRunRule, { isLoading: mockRunning }],
    useRunEndToEndMutation: () => [mockRunEndToEnd, { isLoading: false }],
    useStopTestEnvMutation: () => [mockStop, { isLoading: false }],
}));

import RuleRuns from '../../../../../src/pages/RuleEditor/Simulation/RulePipeline/RuleRuns';
import type { RuleBuild, RuleRun, RuleTestEnv } from '../../../../../src/redux/Api/RulePipeline';

const build = (over: Partial<RuleBuild> = {}): RuleBuild => ({
    buildId: '12', ruleDbId: 24, ruleConfigId: '021@4.0.0', ruleId: '021', version: '4.0.0',
    status: 'passed', createdAt: '2026-11-10T10:00:00Z', hasReport: true,
    image: { ref: 'localhost:5055/tazama/default-rule-021:4.0.0', id: 'sha256:img', digest: 'sha256:man' },
    ...over,
});

const runningEnv: RuleTestEnv = { state: 'running', image: 'localhost:5055/tazama/default-rule-021@sha256:man', startedAt: '2026-11-10T10:05:00Z', expiresAt: '2026-11-10T10:20:00Z' };

const reason = 'Insufficient transaction history';
const ruleRun: RuleRun = {
    kind: 'rule', ok: true, msgId: 'm1', ranAt: '2026-11-10T10:06:00Z', tookMs: 20, reason,
    result: { id: '021@4.0.0', cfg: '4.0.0', subRuleRef: '.x01', indpdntVarbl: 0, prcgTm: 2329104 },
};
const e2eRun: RuleRun = {
    kind: 'e2e', ok: true, msgId: 'm2', ranAt: '2026-11-10T10:07:00Z', tookMs: 1200, reason,
    result: { id: '021@4.0.0', cfg: '4.0.0', subRuleRef: '.x01', indpdntVarbl: 0, wght: 0 },
    alert: {
        transactionID: 'tx-1',
        transaction: { TxTp: 'pacs.002.001.12' },
        report: {
            evaluationID: 'ev-1',
            status: 'NALT',
            tadpResult: {
                typologyResult: [
                    {
                        cfg: 'trs-021@4.0.0', result: 0, workflow: { alertThreshold: 200, interdictionThreshold: 400 },
                        ruleResults: [{ id: 'EFRuP@4.0.0', subRuleRef: 'none', indpdntVarbl: 0, wght: 0 }, { id: '021@4.0.0', subRuleRef: '.x01', indpdntVarbl: 0, wght: 0 }],
                    },
                    { cfg: '999-901-902@4.0.0', result: 100, ruleResults: [{ id: '901@4.0.0', subRuleRef: '.01', indpdntVarbl: 1, wght: 100 }] },
                ],
            },
        },
    },
};

const resolved = (value: unknown) => ({ unwrap: () => Promise.resolve(value) });

describe('RuleRuns', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockTestEnv = { runs: {} };
        mockStaleTestEnv = undefined;
        mockRunning = false;
    });

    afterEach(() => jest.useRealTimers());

    it('runs a passed build in a test Tazama and offers no deploy', () => {
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getByText('Spin up environment & Run')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Deploy/ })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Run rule/ })).toBeEnabled();
        expect(screen.getByRole('button', { name: /Run end to end/ })).toBeEnabled();
        expect(screen.getByText(/Both run in a test Tazama with only this rule in it, and send nothing to the shared Tazama\./)).toBeInTheDocument();
    });

    it('cannot run before Build & Test passes', () => {
        render(<RuleRuns ruleId={24} build={build({ status: 'failed', image: undefined })} canRun />);

        expect(screen.getByRole('button', { name: /Run rule/ })).toBeDisabled();
        expect(screen.getByRole('button', { name: /Run end to end/ })).toBeDisabled();
        expect(screen.getByText('Build & Test has to pass before the rule can run.')).toBeInTheDocument();
    });

    it("shows the rule's test environment, says when it stops, and stops it on request", async () => {
        mockStop.mockReturnValue(resolved({ stopped: true }));
        mockTestEnv = { testEnv: runningEnv, runs: {} };
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getByText('Test environment')).toBeInTheDocument();
        expect(screen.getByText('Running')).toBeInTheDocument();
        expect(screen.getByText(/since .* · stops at /)).toBeInTheDocument();
        expect(screen.getByText(/Both use this rule's test Tazama, which stops on its own at .* or when a new build passes\./)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: /Stop test environment/ }));
        expect(mockStop).toHaveBeenCalledWith(24);
        expect(toast.success).toHaveBeenCalledWith('Test environment stopped');
    });

    it('checks the test environment again while one exists, so an expired one stops showing', () => {
        jest.useFakeTimers();
        mockTestEnv = { testEnv: runningEnv, runs: {} };
        const { rerender } = render(<RuleRuns ruleId={24} build={build()} canRun />);
        jest.advanceTimersByTime(30_000);
        expect(mockRefetch).toHaveBeenCalledTimes(1);

        mockTestEnv = { runs: {} };
        rerender(<RuleRuns ruleId={24} build={build()} canRun />);
        jest.advanceTimersByTime(60_000);
        expect(mockRefetch).toHaveBeenCalledTimes(1);
        expect(screen.queryByText('Test environment')).not.toBeInTheDocument();
    });

    it('says that the first run starts a test environment', () => {
        mockRunning = true;
        mockTestEnv = { testEnv: { ...runningEnv, state: 'starting' }, runs: {} };
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getByText('Starting')).toBeInTheDocument();
        expect(screen.getByText('Starting a test Tazama with only this rule in it. The first run takes up to a minute.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /Stop test environment/ })).toBeDisabled();
    });

    it('runs the rule and end to end, as often as asked', async () => {
        mockRunRule.mockReturnValue(resolved(ruleRun));
        mockRunEndToEnd.mockReturnValue(resolved(e2eRun));
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        await userEvent.click(screen.getByRole('button', { name: /Run rule/ }));
        await userEvent.click(screen.getByRole('button', { name: /Run rule/ }));
        await userEvent.click(screen.getByRole('button', { name: /Run end to end/ }));

        expect(mockRunRule).toHaveBeenNthCalledWith(2, 24);
        expect(mockRunEndToEnd).toHaveBeenCalledWith(24);
        expect(toast.success).toHaveBeenCalledWith('Rule: .x01 · Insufficient transaction history');
        expect(toast.success).toHaveBeenCalledWith('End to end: .x01 · Insufficient transaction history');
    });

    it('shows the raw rule result and the whole alert of the end-to-end run', () => {
        mockTestEnv = { runs: { rule: ruleRun, e2e: e2eRun } };
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getByText('Rule result')).toBeInTheDocument();
        expect(screen.getByText('.x01 · Insufficient transaction history · independent variable 0')).toBeInTheDocument();
        expect(screen.getByText(/took 20 ms · message m1/)).toBeInTheDocument();
        expect(screen.getByText('Rule result, as the rule returned it')).toBeInTheDocument();
        expect(screen.getByText(/"prcgTm": 2329104/)).toBeInTheDocument();

        expect(screen.getByText('End-to-end evaluation')).toBeInTheDocument();
        expect(screen.getByText('No alert')).toBeInTheDocument();
        expect(screen.getByText('This rule: .x01 · Insufficient transaction history · independent variable 0')).toBeInTheDocument();
        expect(screen.getByText('Typology trs-021@4.0.0 · score 0 (alert at 200, interdiction at 400)')).toBeInTheDocument();
        expect(screen.getByText('Typology 999-901-902@4.0.0 · score 100')).toBeInTheDocument();
        expect(screen.getByText('901@4.0.0 → .01 · indpdntVarbl 1 · wght 100')).toBeInTheDocument();
        expect(screen.getByText('Evaluation ev-1')).toBeInTheDocument();
        expect(screen.getByText('Alert, as Tazama stored it')).toBeInTheDocument();
        expect(screen.getByText(/"transactionID": "tx-1"/)).toBeInTheDocument();
    });

    it("shows nothing of the previous rule while the new rule's environment loads", () => {
        mockStaleTestEnv = { testEnv: runningEnv, runs: { rule: ruleRun } };
        mockTestEnv = undefined;
        const { container } = render(<RuleRuns ruleId={25} build={build()} canRun />);

        expect(container).toBeEmptyDOMElement();
    });

    it('marks the rule as simulated after a run that passed, not after one that failed', async () => {
        const onRunPassed = jest.fn();
        mockRunRule.mockReturnValueOnce(resolved({ ...ruleRun, ok: false, error: 'boom' })).mockReturnValueOnce(resolved(ruleRun));
        render(<RuleRuns ruleId={24} build={build()} canRun onRunPassed={onRunPassed} />);

        await userEvent.click(screen.getByRole('button', { name: /Run rule/ }));
        expect(onRunPassed).not.toHaveBeenCalled();
        await userEvent.click(screen.getByRole('button', { name: /Run rule/ }));
        expect(onRunPassed).toHaveBeenCalledTimes(1);
    });

    it('shows runs that failed', () => {
        mockTestEnv = {
            runs: {
                rule: { kind: 'rule', ok: false, ranAt: '2026-11-10T10:06:00Z', tookMs: 3, error: 'event-adjudicator did not start' },
                e2e: { kind: 'e2e', ok: false, ranAt: '2026-11-10T10:07:00Z', tookMs: 60000, error: 'No evaluation for m2 within 60 s' },
            },
        };
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getAllByText('Failed')).toHaveLength(2);
        expect(screen.getByText('event-adjudicator did not start')).toBeInTheDocument();
        expect(screen.getByText('No evaluation for m2 within 60 s')).toBeInTheDocument();
    });

    it('lets only editors run, while everyone sees the results', () => {
        mockTestEnv = { testEnv: runningEnv, runs: { rule: ruleRun } };
        render(<RuleRuns ruleId={24} build={build()} canRun={false} />);

        expect(screen.queryByRole('button', { name: /Run rule/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Stop test environment/ })).not.toBeInTheDocument();
        expect(screen.getByText('Test environment')).toBeInTheDocument();
        expect(screen.getByText('Rule result')).toBeInTheDocument();
    });
});
