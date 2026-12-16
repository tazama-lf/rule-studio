import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import toast from 'react-hot-toast';

jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));

const mockRun = jest.fn();
let mockRuns: unknown;
let mockStaleRuns: unknown;
let mockRunning = false;
jest.mock('../../../../../src/redux/Api/RulePipeline', () => ({
    useGetRuleRunsQuery: () => ({ data: mockStaleRuns ?? mockRuns, currentData: mockRuns }),
    useRunRuleMutation: () => [mockRun, { isLoading: mockRunning }],
}));

import RuleRuns from '../../../../../src/pages/RuleEditor/Simulation/RulePipeline/RuleRuns';
import type { RuleBuild, RuleRun } from '../../../../../src/redux/Api/RulePipeline';

const build = (over: Partial<RuleBuild> = {}): RuleBuild => ({
    buildId: '12', ruleDbId: 24, ruleConfigId: '021@4.0.0', ruleId: '021', version: '4.0.0',
    status: 'passed', createdAt: '2026-11-10T10:00:00Z', hasReport: true,
    image: { ref: 'localhost:5055/tazama/default-rule-021:4.0.0', id: 'sha256:img', digest: 'sha256:man' },
    ...over,
});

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
        mockRuns = {};
        mockStaleRuns = undefined;
        mockRunning = false;
    });

    it('offers one Run that starts and removes its own test Tazama', () => {
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getByText('Spin up environment & Run')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^Run$/ })).toBeEnabled();
        expect(screen.queryByRole('button', { name: /Deploy|Stop|end to end/ })).not.toBeInTheDocument();
        expect(screen.getByText(/replays the evaluated transaction straight to the rule, then removes the Tazama/)).toBeInTheDocument();
    });

    it('cannot run before Build & Test passes', () => {
        render(<RuleRuns ruleId={24} build={build({ status: 'failed', image: undefined })} canRun />);

        expect(screen.getByRole('button', { name: /^Run$/ })).toBeDisabled();
        expect(screen.getByText('Build & Test has to pass before the rule can run.')).toBeInTheDocument();
    });

    it('says what happens while a run is going', () => {
        mockRunning = true;
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getByText('Starting a test Tazama with only this rule in it and running the transactions. This takes about 10 s.')).toBeInTheDocument();
    });

    it('runs again on every press and marks the rule simulated when both results passed', async () => {
        const onRunPassed = jest.fn();
        mockRun.mockReturnValue(resolved({ rule: ruleRun, e2e: e2eRun }));
        render(<RuleRuns ruleId={24} build={build()} canRun onRunPassed={onRunPassed} />);

        await userEvent.click(screen.getByRole('button', { name: /^Run$/ }));
        await userEvent.click(screen.getByRole('button', { name: /^Run$/ }));

        expect(mockRun).toHaveBeenNthCalledWith(2, 24);
        expect(toast.success).toHaveBeenCalledWith('Rule: .x01 · Insufficient transaction history');
        expect(onRunPassed).toHaveBeenCalledTimes(2);
    });

    it('does not mark the rule simulated when its run finishes after a newer build or another rule was opened', async () => {
        const onRunPassed = jest.fn();
        let finish: (runs: unknown) => void = () => undefined;
        mockRun.mockReturnValue({ unwrap: () => new Promise((resolve) => { finish = resolve; }) });
        const { rerender } = render(<RuleRuns ruleId={24} build={build()} canRun onRunPassed={onRunPassed} />);

        await userEvent.click(screen.getByRole('button', { name: /^Run$/ }));
        rerender(<RuleRuns ruleId={24} build={build({ buildId: '13' })} canRun onRunPassed={onRunPassed} />);
        await act(async () => { finish({ rule: ruleRun, e2e: e2eRun }); });

        expect(toast.success).toHaveBeenCalledWith('Rule: .x01 · Insufficient transaction history');
        expect(onRunPassed).not.toHaveBeenCalled();
    });

    it('does not mark the rule simulated when its run finishes after the Simulation tab was left', async () => {
        const onRunPassed = jest.fn();
        let finish: (runs: unknown) => void = () => undefined;
        mockRun.mockReturnValue({ unwrap: () => new Promise((resolve) => { finish = resolve; }) });
        const { unmount } = render(<RuleRuns ruleId={24} build={build()} canRun onRunPassed={onRunPassed} />);

        await userEvent.click(screen.getByRole('button', { name: /^Run$/ }));
        unmount();
        await act(async () => { finish({ rule: ruleRun, e2e: e2eRun }); });

        expect(onRunPassed).not.toHaveBeenCalled();
    });

    it('reports the first failure and does not mark the rule simulated', async () => {
        const onRunPassed = jest.fn();
        mockRun.mockReturnValue(resolved({ rule: { ...ruleRun, ok: false, error: 'Not run: end to end failed' }, e2e: { ...e2eRun, ok: false, error: 'No evaluation for m2 within 60 s' } }));
        render(<RuleRuns ruleId={24} build={build()} canRun onRunPassed={onRunPassed} />);

        await userEvent.click(screen.getByRole('button', { name: /^Run$/ }));

        expect(toast.error).toHaveBeenCalledWith('No evaluation for m2 within 60 s');
        expect(onRunPassed).not.toHaveBeenCalled();
    });

    it('shows the raw rule result and the whole alert of the end-to-end run', () => {
        mockRuns = { rule: ruleRun, e2e: e2eRun };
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

    it("shows nothing of the previous rule while the new rule's results load", () => {
        mockStaleRuns = { rule: ruleRun };
        mockRuns = undefined;
        const { container } = render(<RuleRuns ruleId={25} build={build()} canRun />);

        expect(container).toBeEmptyDOMElement();
    });

    it('shows runs that failed', () => {
        mockRuns = {
            rule: { kind: 'rule', ok: false, ranAt: '2026-11-10T10:06:00Z', tookMs: 3, error: 'event-adjudicator did not start' },
            e2e: { kind: 'e2e', ok: false, ranAt: '2026-11-10T10:07:00Z', tookMs: 60000, error: 'No evaluation for m2 within 60 s' },
        };
        render(<RuleRuns ruleId={24} build={build()} canRun />);

        expect(screen.getAllByText('Failed')).toHaveLength(2);
        expect(screen.getByText('event-adjudicator did not start')).toBeInTheDocument();
        expect(screen.getByText('No evaluation for m2 within 60 s')).toBeInTheDocument();
    });

    it('lets only editors run, while everyone sees the results', () => {
        mockRuns = { rule: ruleRun };
        render(<RuleRuns ruleId={24} build={build()} canRun={false} />);

        expect(screen.queryByRole('button', { name: /^Run$/ })).not.toBeInTheDocument();
        expect(screen.getByText('Rule result')).toBeInTheDocument();
    });
});
