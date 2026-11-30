import { setTimeout as sleep } from 'node:timers/promises';
import type { RuleResultView } from './rule-pipeline.types';

interface Outcome {
  subRuleRef: string;
  reason?: string;
}

export interface RuleConfiguration {
  id: string;
  cfg: string;
  config?: {
    bands?: Outcome[];
    cases?: { alternative: Outcome; expressions: Outcome[] };
    exitConditions?: Outcome[];
  };
  [key: string]: unknown;
}

export interface RuleTarget {
  ruleId: string;
  version: string;
  tenantId: string;
  txtp: string;
  config: RuleConfiguration;
}

export interface ConfigRef {
  id: string;
  cfg: string;
}

interface NetworkMapTypology extends ConfigRef {
  rules: ConfigRef[];
}

interface NetworkMapMessage extends ConfigRef {
  txTp: string;
  typologies: NetworkMapTypology[];
}

export interface NetworkMap {
  active: boolean;
  cfg: string;
  tenantId: string;
  messages: NetworkMapMessage[];
  [key: string]: unknown;
}

export interface Typology extends ConfigRef {
  tenantId: string;
  desc: string;
  typology_name: string;
  rules: Array<ConfigRef & { termId: string; wghts: Array<{ ref: string; wght: number }> }>;
  workflow: { alertThreshold: number; interdictionThreshold: number; flowProcessor?: string };
  expression: string[];
}

export const TYPOLOGY_ID = 'typology-processor';
const FLOW_PROCESSOR_REFS = ['.err', 'override', 'non-overridable-block', 'overridable-block', 'none'];

export const ruleRef = (target: Pick<RuleTarget, 'ruleId' | 'version'>): string => `${target.ruleId}@${target.version}`;
export const typologyCfg = (target: Pick<RuleTarget, 'ruleId' | 'version'>): string => `trs-${target.ruleId}@${target.version}`;
export const pinnedImage = (image: { ref: string; digest?: string }): string => `${image.ref.replace(/:[^:/]+$/, '')}@${image.digest}`;
export const termId = (id: string, cfg: string): string => `v${id.replace('@', 'at').replace(/\./g, '')}at${cfg.replace(/\./g, '')}`;

export function reasonOf(config: RuleConfiguration, result: Pick<RuleResultView, 'subRuleRef' | 'reason'>): string | undefined {
  const { bands, cases, exitConditions } = config.config ?? {};
  const known = [...(exitConditions ?? []), ...(bands ?? []), ...(cases ? [cases.alternative, ...cases.expressions] : [])];
  return result.reason ?? known.find((o) => o.subRuleRef === result.subRuleRef)?.reason;
}

function outcomes(config: RuleConfiguration): { exits: string[]; results: string[] } {
  const { bands, cases, exitConditions } = config.config ?? {};
  const results = cases
    ? [cases.alternative.subRuleRef, ...cases.expressions.map((e) => e.subRuleRef)]
    : (bands ?? []).map((b) => b.subRuleRef);
  return { exits: (exitConditions ?? []).map((e) => e.subRuleRef), results };
}

export function ruleTypology(target: RuleTarget, flowProcessor?: ConfigRef): Typology {
  const id = ruleRef(target);
  const term = termId(id, target.config.cfg);
  const { exits, results } = outcomes(target.config);
  return {
    id: TYPOLOGY_ID,
    cfg: typologyCfg(target),
    tenantId: target.tenantId,
    desc: `Rule Studio typology for rule ${id}`,
    typology_name: `Rule Studio ${id}`,
    rules: [
      {
        id,
        cfg: target.config.cfg,
        termId: term,
        wghts: [
          { ref: '.err', wght: 0 },
          ...exits.map((ref) => ({ ref, wght: 0 })),
          ...results.map((ref, i) => ({ ref, wght: (i + 1) * 100 })),
        ],
      },
      ...(flowProcessor
        ? [
            {
              ...flowProcessor,
              termId: termId(flowProcessor.id, flowProcessor.cfg),
              wghts: FLOW_PROCESSOR_REFS.map((ref) => ({ ref, wght: 0 })),
            },
          ]
        : []),
    ],
    workflow: { alertThreshold: 200, interdictionThreshold: 400, ...(flowProcessor ? { flowProcessor: flowProcessor.id } : {}) },
    expression: ['Add', term],
  };
}

export function ruleNetworkMap(target: RuleTarget, typology: Typology): NetworkMap {
  return {
    active: true,
    cfg: '1.0.0',
    tenantId: target.tenantId,
    messages: [
      {
        id: `${target.txtp}@1.0.0`,
        cfg: '1.0.0',
        txTp: target.txtp,
        typologies: [{ id: typology.id, cfg: typology.cfg, rules: typology.rules.map(({ id, cfg }) => ({ id, cfg })) }],
      },
    ],
  };
}

export async function poll<T>(deadline: number, probe: () => Promise<T | undefined>): Promise<T | undefined> {
  const value = await probe();
  if (value !== undefined || Date.now() >= deadline) return value;
  await sleep(1000);
  return await poll(deadline, probe);
}

export async function within<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  const timer = new AbortController();
  const expired = sleep(ms, undefined, { signal: timer.signal }).then(() => {
    throw new Error(message);
  });
  return await Promise.race([work, expired]).finally(() => {
    timer.abort();
  });
}

export function parse(text: string): unknown {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return text;
  }
}
