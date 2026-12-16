import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import { Box, Chip } from "@mui/material";
import { useEffect, useRef } from "react";
import toast from "react-hot-toast";
import Button from "../../../../components/Button";
import { Text } from "../../../../components/Text";
import { useGetRuleRunsQuery, useRunRuleMutation, type RuleBuild, type RuleResult, type RuleRun } from "../../../../redux/Api/RulePipeline";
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

const hintOf = (digest: string | undefined, running: boolean): string => {
    if (!digest) return 'Build & Test has to pass before the rule can run.'
    if (running) return 'Starting a test Tazama with only this rule in it and running the transactions. This takes about 10 s.'
    return 'Run starts a test Tazama with only this rule in it, sends a new pacs.008 and pacs.002 through it, replays the evaluated transaction straight to the rule, then removes the Tazama. Nothing is sent to the shared Tazama.'
}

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
    const { currentData: data } = useGetRuleRunsQuery(ruleId as number, { skip: !ruleId, refetchOnMountOrArgChange: true })
    const [runRule, { isLoading: running }] = useRunRuleMutation()
    const shown = useRef({ ruleId, buildId: build?.buildId })
    useEffect(() => {
        shown.current = { ruleId, buildId: build?.buildId }
        return () => { shown.current = { ruleId: undefined, buildId: undefined } }
    })

    if (!ruleId || !data) return null
    const digest = build?.status === 'passed' ? build.image?.digest : undefined
    const { rule, e2e } = data

    const handleRun = () => {
        const tested = { ruleId, buildId: build?.buildId }
        void runRule(ruleId).unwrap()
            .then((runs) => {
                const failed = [runs.e2e, runs.rule].find((run) => !run?.ok)
                if (failed) {
                    toast.error(failed.error ?? 'The run failed')
                    return
                }
                toast.success(`Rule: ${describeResult(runs.rule?.result, runs.rule?.reason)}`)
                if (shown.current.ruleId === tested.ruleId && shown.current.buildId === tested.buildId) onRunPassed?.()
            })
            .catch((err: unknown) => toast.error(errorOf(err, 'The run could not start')))
    }

    return (
        <Box mt={3} p={2} border={'1px solid'} borderColor={'static.border'} borderRadius={2}>
            <Text size={'main'} color="black">Spin up environment & Run</Text>

            {canRun &&
                <>
                    <Box mt={2}>
                        <Button
                            height="40px"
                            width="150px"
                            type="primary"
                            size="md"
                            text="Run"
                            Icon={PlayArrowIcon}
                            loading={running}
                            disabled={running || !digest}
                            onClick={handleRun}
                        />
                    </Box>
                    <Text size={'sub'} color="text.ternary" sx={{ mt: 1 }}>{hintOf(digest, running)}</Text>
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
