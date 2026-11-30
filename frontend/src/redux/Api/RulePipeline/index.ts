import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import { getAuthToken } from "../../../utils/Common/storage";

const BASE_URL = import.meta.env.VITE_API_URL as string;

export type RuleBuildStatus = "queued" | "running" | "passed" | "failed" | "error";

export interface RuleResult {
    id?: string;
    cfg?: string;
    subRuleRef: string;
    reason?: string;
    indpdntVarbl?: number;
    wght?: number;
    prcgTm?: number;
    [key: string]: unknown;
}

export interface RuleBuild {
    buildId: string;
    ruleDbId: number;
    ruleConfigId: string;
    ruleId: string;
    version: string;
    status: RuleBuildStatus;
    stage?: string;
    requestedBy?: string;
    createdAt: string;
    finishedAt?: string;
    error?: string;
    tests?: { total: number; passed: number; failed: number; success: boolean; coverageThresholdMet: boolean };
    package?: { file: string; integrity: string; shasum: string; size: number };
    image?: { ref: string; id: string; digest?: string };
    gitRepo?: string;
    durationsMs?: Record<string, number>;
    hasReport: boolean;
}

export interface TypologyResult {
    cfg: string;
    result?: number;
    workflow?: { alertThreshold?: number; interdictionThreshold?: number };
    ruleResults?: Array<RuleResult & { id: string }>;
}

export interface Evaluation {
    evaluationID?: string;
    status?: string;
    timestamp?: string;
    tadpResult?: { typologyResult?: TypologyResult[] };
}

export interface RuleAlert {
    report: Evaluation;
    transaction?: Record<string, unknown>;
    networkMap?: Record<string, unknown>;
    dataCache?: Record<string, unknown>;
    [key: string]: unknown;
}

export interface RuleRun {
    kind: "rule" | "e2e";
    ok: boolean;
    msgId?: string;
    ranAt: string;
    tookMs: number;
    result?: RuleResult;
    reason?: string;
    alert?: RuleAlert;
    error?: string;
}

export interface RuleTestEnv {
    state: "starting" | "running";
    image: string;
    startedAt: string;
    expiresAt: string;
}

export interface RuleTestEnvView {
    testEnv?: RuleTestEnv;
    runs: { rule?: RuleRun; e2e?: RuleRun };
}

export interface RulePipelineConfig {
    enabled: boolean;
    npm: { source: string; registry?: string; scopeRegistry?: string; cache?: string };
    image: { build: boolean; registry: string; namespace: string };
    git: { kind: string; url?: string; owner?: string; branch?: string };
}

export const rulePipelineUrl = `${BASE_URL}/rule-pipeline`;

export const rulePipelineApi = createApi({
    reducerPath: "rulePipelineApi",
    baseQuery: fetchBaseQuery({
        baseUrl: `${rulePipelineUrl}/`,
        prepareHeaders: (headers) => {
            const token = getAuthToken();
            if (token) headers.set("authorization", `Bearer ${token}`);
            return headers;
        },
    }),
    tagTypes: ["TestEnv", "LatestBuild"],
    endpoints: (builder) => ({
        getPipelineConfig: builder.query<RulePipelineConfig, void>({
            query: () => ({ url: "config", method: "GET" }),
        }),
        startRuleBuild: builder.mutation<RuleBuild, number>({
            query: (ruleId) => ({ url: `rules/${ruleId}/builds`, method: "POST" }),
            invalidatesTags: (_result, _error, ruleId) => [{ type: "LatestBuild", id: ruleId }],
        }),
        getRuleTestEnv: builder.query<RuleTestEnvView, number>({
            query: (ruleId) => ({ url: `rules/${ruleId}/test-env`, method: "GET" }),
            providesTags: ["TestEnv"],
        }),
        runRule: builder.mutation<RuleRun, number>({
            query: (ruleId) => ({ url: `rules/${ruleId}/runs/rule`, method: "POST" }),
            invalidatesTags: ["TestEnv"],
        }),
        runEndToEnd: builder.mutation<RuleRun, number>({
            query: (ruleId) => ({ url: `rules/${ruleId}/runs/end-to-end`, method: "POST" }),
            invalidatesTags: ["TestEnv"],
        }),
        stopTestEnv: builder.mutation<{ stopped: boolean }, number>({
            query: (ruleId) => ({ url: `rules/${ruleId}/test-env`, method: "DELETE" }),
            invalidatesTags: ["TestEnv"],
        }),
        getLatestRuleBuild: builder.query<{ build: RuleBuild | null }, number>({
            query: (ruleId) => ({ url: `rules/${ruleId}/builds/latest`, method: "GET" }),
            providesTags: (_result, _error, ruleId) => [{ type: "LatestBuild", id: ruleId }],
        }),
        getRuleBuild: builder.query<RuleBuild, string>({
            query: (buildId) => ({ url: `builds/${buildId}`, method: "GET" }),
        }),
        getRuleBuildReport: builder.query<string, string>({
            query: (buildId) => ({ url: `builds/${buildId}/report`, method: "GET", responseHandler: "text" }),
        }),
    }),
});

export const {
    useGetPipelineConfigQuery,
    useStartRuleBuildMutation,
    useGetLatestRuleBuildQuery,
    useGetRuleBuildQuery,
    useGetRuleBuildReportQuery,
    useGetRuleTestEnvQuery,
    useRunRuleMutation,
    useRunEndToEndMutation,
    useStopTestEnvMutation,
} = rulePipelineApi;
