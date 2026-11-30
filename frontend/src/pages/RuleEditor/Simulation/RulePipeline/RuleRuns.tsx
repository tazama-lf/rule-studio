import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import StopIcon from '@mui/icons-material/Stop';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import { Box, Chip } from "@mui/material";
import { useEffect } from "react";
import toast from "react-hot-toast";
import Button from "../../../../components/Button";
import { Text } from "../../../../components/Text";
import { useGetRuleTestEnvQuery, useRunEndToEndMutation, useRunRuleMutation, useStopTestEnvMutation, type RuleBuild, type RuleResult, type RuleRun, type RuleTestEnv } from "../../../../redux/Api/RulePipeline";
import { describeResult, formatDuration } from "./useRulePipelineController";

interface IRuleRuns {
    ruleId?: number
    build?: RuleBuild
    canRun: boolean
    onRunPassed?: () => void
}

type ChipColor = 'success' | 'info' | 'warning' | 'error' | 'default'

const Mono = ({ children }: { children: React.ReactNode }) => (
    <Text size={'sub'} color="black" sx={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{children}</Text>
)

const TEST_ENV_STATE: Record<RuleTestEnv['state'], { label: string; color: ChipColor }> = {
    starting: { label: 'Starting', color: 'info' },
    running: { label: 'Running', color: 'success' },
}

const timeOf = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const hintOf = (digest: string | undefined, testEnv: RuleTestEnv | undefined, starting: boolean): string => {
    if (!digest) return 'Build & Test has to pass before the rule can run.'
    if (starting) return 'Starting a test Tazama with only this rule in it. The first run takes up to a minute.'
    const runs = 'Run rule sends the latest evaluated transaction straight to this rule. Run end to end sends a new pacs.008 and pacs.002 through TMS and shows the alert.'
    if (testEnv) return `${runs} Both use this rule's test Tazama, which stops on its own at ${timeOf(testEnv.expiresAt)} or when a new build passes.`
    return `${runs} Both run in a test Tazama with only this rule in it, and send nothing to the shared Tazama.`
}

const TestEnvironment = ({ testEnv }: { testEnv: RuleTestEnv }) => (
    <Box display={'flex'} alignItems={'center'} flexWrap={'wrap'} gap={1.5} mt={1.5}>
        <Text size={'sub'} weight={600} color="black">Test environment</Text>
        <Chip size="small" label={TEST_ENV_STATE[testEnv.state].label} color={TEST_ENV_STATE[testEnv.state].color} />
        <Text size={'sub'} color="text.ternary">
            since {timeOf(testEnv.startedAt)}{testEnv.state === 'running' ? ` · stops at ${timeOf(testEnv.expiresAt)}` : ''}
        </Text>
    </Box>
)

const EVALUATION_STATUS: Record<string, { label: string; color: ChipColor }> = {
    ALRT: { label: 'Alert', color: 'error' },
    NALT: { label: 'No alert', color: 'success' },
}

const errorOf = (err: unknown, fallback: string): string => {
    const message = (err as { data?: { message?: unknown } } | undefined)?.data?.message
    return typeof message === 'string' ? message : fallback
}

const ResultCard = ({ title, chip, run, children }: { title: string; chip: { label: string; color: ChipColor }; run: RuleRun; children: React.ReactNode }) => (
    <Box p={2} border={'1px solid'} borderColor={'static.border'} borderRadius={2} sx={{ minWidth: 0 }}>
        <Box display={'flex'} alignItems={'center'} gap={1.5} mb={1}>
            <Text size={'body'} weight={600} color="black">{title}</Text>
            <Chip size="small" label={chip.label} color={chip.color} />
        </Box>
        {children}
        <Text size={'sub'} color="text.ternary" sx={{ mt: 1 }}>
            {new Date(run.ranAt).toLocaleString()} · took {formatDuration(run.tookMs)}{run.msgId ? ` · message ${run.msgId}` : ''}
        </Text>
    </Box>
)

const Raw = ({ label, value }: { label: string; value: unknown }) => (
    <Box mt={1.5}>
        <Text size={'sub'} color="text.ternary">{label}</Text>
        <Box component="pre" sx={{ mt: 0.5, mb: 0, p: 1.5, maxHeight: 420, overflow: 'auto', bgcolor: 'rgba(0,0,0,0.04)', borderRadius: 1, fontSize: 12, fontFamily: 'monospace' }}>
            {JSON.stringify(value, null, 2)}
        </Box>
    </Box>
)

const variableOf = (result: RuleResult): string => `independent variable ${String(result.indpdntVarbl ?? '-')}`

const RuleRunResult = ({ run }: { run: RuleRun }) => (
    <ResultCard title="Rule result" run={run} chip={run.result ? { label: run.result.subRuleRef, color: run.ok ? 'success' : 'error' } : { label: 'Failed', color: 'error' }}>
        {run.result
            ? <>
                <Mono>{describeResult(run.result, run.reason)} · {variableOf(run.result)}</Mono>
                <Raw label="Rule result, as the rule returned it" value={run.result} />
            </>
            : <Mono>{run.error}</Mono>}
    </ResultCard>
)

const EvaluationResult = ({ run }: { run: RuleRun }) => {
    const evaluation = run.alert?.report
    const status = evaluation?.status ? EVALUATION_STATUS[evaluation.status] ?? { label: evaluation.status, color: 'default' } : { label: 'Failed', color: 'error' as const }
    return (
        <ResultCard title="End-to-end evaluation" run={run} chip={status}>
            {run.result ? <Mono>This rule: {describeResult(run.result, run.reason)} · {variableOf(run.result)}</Mono> : <Mono>{run.error}</Mono>}
            {evaluation?.tadpResult?.typologyResult?.map((typology) => (
                <Box key={typology.cfg} mt={1.5}>
                    <Text size={'sub'} weight={600} color="black">
                        Typology {typology.cfg} · score {typology.result ?? 0}
                        {typology.workflow ? ` (alert at ${typology.workflow.alertThreshold ?? '-'}, interdiction at ${typology.workflow.interdictionThreshold ?? '-'})` : ''}
                    </Text>
                    {typology.ruleResults?.map((rule) => (
                        <Mono key={rule.id}>{rule.id} → {rule.subRuleRef} · indpdntVarbl {String(rule.indpdntVarbl ?? '-')} · wght {String(rule.wght ?? '-')}</Mono>
                    ))}
                </Box>
            ))}
            {evaluation?.evaluationID && <Text size={'sub'} color="text.ternary" sx={{ mt: 1.5 }}>Evaluation {evaluation.evaluationID}</Text>}
            {run.alert && <Raw label="Alert, as Tazama stored it" value={run.alert} />}
        </ResultCard>
    )
}

const RuleRuns = ({ ruleId, build, canRun, onRunPassed }: IRuleRuns) => {
    const { currentData: data, refetch } = useGetRuleTestEnvQuery(ruleId as number, { skip: !ruleId, refetchOnMountOrArgChange: true })
    const [runRule, { isLoading: runningRule }] = useRunRuleMutation()
    const [runEndToEnd, { isLoading: runningEndToEnd }] = useRunEndToEndMutation()
    const [stopTestEnv, { isLoading: stopping }] = useStopTestEnvMutation()

    const envExists = Boolean(data?.testEnv)
    useEffect(() => {
        if (!envExists) return
        const timer = setInterval(() => { void refetch() }, 30_000)
        return () => clearInterval(timer)
    }, [envExists, refetch])

    if (!ruleId || !data) return null
    const busy = runningRule || runningEndToEnd || stopping
    const digest = build?.status === 'passed' ? build.image?.digest : undefined
    const { testEnv, runs: { rule, e2e } } = data
    const starting = (runningRule || runningEndToEnd) && testEnv?.state !== 'running'

    const handleStop = () => {
        void stopTestEnv(ruleId).unwrap()
            .then(() => toast.success('Test environment stopped'))
            .catch((err: unknown) => toast.error(errorOf(err, 'The test environment could not be stopped')))
    }

    const report = (run: RuleRun) => {
        if (!run.ok) {
            toast.error(run.error ?? 'The run failed')
            return
        }
        toast.success(`${run.kind === 'rule' ? 'Rule' : 'End to end'}: ${describeResult(run.result, run.reason)}`)
        onRunPassed?.()
    }

    return (
        <Box mt={3} p={2} border={'1px solid'} borderColor={'static.border'} borderRadius={2}>
            <Text size={'main'} color="black">Spin up environment & Run</Text>
            {testEnv && <TestEnvironment testEnv={testEnv} />}

            {canRun &&
                <>
                    <Box display={'flex'} flexWrap={'wrap'} alignItems={'center'} gap={2} mt={2}>
                        <Button
                            height="40px"
                            width="150px"
                            type="primary"
                            size="md"
                            text="Run rule"
                            Icon={PlayArrowIcon}
                            loading={runningRule}
                            disabled={busy || !digest}
                            onClick={() => { void runRule(ruleId).unwrap().then(report).catch((err: unknown) => toast.error(errorOf(err, 'The rule run could not start'))) }}
                        />
                        <Button
                            height="40px"
                            width="190px"
                            type="secondary"
                            size="md"
                            text="Run end to end"
                            Icon={SwapHorizIcon}
                            loading={runningEndToEnd}
                            disabled={busy || !digest}
                            onClick={() => { void runEndToEnd(ruleId).unwrap().then(report).catch((err: unknown) => toast.error(errorOf(err, 'The end-to-end run could not start'))) }}
                        />
                        {testEnv &&
                            <Button
                                height="40px"
                                width="230px"
                                type="secondary"
                                size="md"
                                text="Stop test environment"
                                Icon={StopIcon}
                                loading={stopping}
                                disabled={busy}
                                onClick={handleStop}
                            />
                        }
                    </Box>
                    <Text size={'sub'} color="text.ternary" sx={{ mt: 1 }}>{hintOf(digest, testEnv, starting)}</Text>
                </>
            }

            {(rule || e2e) &&
                <Box mt={2} display={'grid'} gridTemplateColumns={{ xs: '1fr', md: '1fr 1fr' }} gap={2} alignItems={'start'}>
                    {rule && <RuleRunResult run={rule} />}
                    {e2e && <EvaluationResult run={e2e} />}
                </Box>
            }
        </Box>
    )
}

export default RuleRuns
