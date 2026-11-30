import { setTimeout as sleep } from 'node:timers/promises';
import { type NetworkMap, parse, poll, reasonOf, ruleRef, type RuleTarget, TYPOLOGY_ID, typologyCfg } from './rule-target';
import type { RuleAlert, RuleResultView, RuleRunResult, RuleRuns } from './rule-pipeline.types';
import { type Message, msgIdOf, sampleTransactions } from './rule-samples';

export interface TazamaEndpoints {
  tmsUrl: string;
  natsUtilsUrl: string;
  evaluation: (msgId: string) => Promise<RuleAlert | undefined>;
}

const TIMEOUT_MS = 15_000;

export function replayNetworkMap(target: RuleTarget): NetworkMap {
  return {
    active: true,
    cfg: '1.0.0',
    tenantId: target.tenantId,
    messages: [
      {
        id: `${target.txtp}@1.0.0`,
        cfg: '1.0.0',
        txTp: target.txtp,
        typologies: [{ id: TYPOLOGY_ID, cfg: `trs-run-${ruleRef(target)}`, rules: [{ id: ruleRef(target), cfg: target.config.cfg }] }],
      },
    ],
  };
}

function messageFor(messages: Message[], txtp: string): Message {
  const message = messages.find((m) => m.TxTp === txtp);
  if (!message) {
    throw new Error(`There is no sample ${txtp} message; end-to-end runs support ${messages.map((m) => m.TxTp).join(' and ')} rules`);
  }
  return message;
}

export const failedRun = (kind: RuleRunResult['kind'], startedAt: number, error: string): RuleRunResult => ({
  kind,
  ok: false,
  ranAt: new Date(startedAt).toISOString(),
  tookMs: Date.now() - startedAt,
  error,
});

export class RuleRunner {
  constructor(private readonly tazama: TazamaEndpoints) {}

  async run(target: RuleTarget): Promise<RuleRuns> {
    const e2e = await this.endToEnd(target);
    const started = Date.now();
    const rule = await this.runRule(target, e2e.msgId ?? '').catch((err: unknown) => failedRun('rule', started, (err as Error).message));
    return { e2e, rule };
  }

  async runRule(target: RuleTarget, id: string, timeoutMs = 30_000): Promise<RuleRunResult> {
    const evaluated = await this.evaluatedMessage(id, target);
    const started = Date.now();
    const response = await fetch(`${this.tazama.natsUtilsUrl}/natsPublish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        functionName: `trs-run-${target.ruleId}`,
        awaitReply: true,
        destination: `sub-rule-${ruleRef(target)}`,
        consumer: `pub-rule-${ruleRef(target)}`,
        message: { ...evaluated, networkMap: replayNetworkMap(target), metaData: { prcgTmDp: 0, prcgTmED: 0 } },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = parse(await response.text()) as
      | { data?: { transaction?: Record<string, unknown>; ruleResult?: RuleResultView } }
      | undefined;
    if (!response.ok) throw new Error(`nats-utilities answered HTTP ${response.status}: ${JSON.stringify(body).slice(0, 300)}`);
    const reply = body?.data;
    if (!reply?.ruleResult?.subRuleRef) throw new Error(`The rule replied without a result: ${JSON.stringify(body).slice(0, 300)}`);
    if (reply.transaction && msgIdOf(reply.transaction) !== id) {
      throw new Error('The result of another transaction arrived first; run it again');
    }
    const result = reply.ruleResult;
    const reason = reasonOf(target.config, result);
    const failed = result.subRuleRef === '.err';
    return {
      kind: 'rule',
      ok: !failed,
      msgId: id,
      ranAt: new Date(started).toISOString(),
      tookMs: Date.now() - started,
      result,
      reason,
      error: failed ? reason : undefined,
    };
  }

  async endToEnd(target: RuleTarget, timeoutMs = 60_000): Promise<RuleRunResult> {
    const started = Date.now();
    const { msgId, alert } = await this.evaluateSample(target, timeoutMs);
    const typologies = alert.report.tadpResult?.typologyResult ?? [];
    const result = typologies.find((t) => t.cfg === typologyCfg(target))?.ruleResults?.find((r) => r.id === ruleRef(target));
    if (!result) {
      const seen = typologies.map((t) => t.cfg).join(', ');
      throw new Error(`The evaluation of ${msgId} has no result from ${ruleRef(target)} (typologies: ${seen || 'none'})`);
    }
    const reason = reasonOf(target.config, result);
    return {
      kind: 'e2e',
      ok: result.subRuleRef !== '.err',
      msgId,
      ranAt: new Date(started).toISOString(),
      tookMs: Date.now() - started,
      result,
      reason,
      alert,
      error: result.subRuleRef === '.err' ? reason : undefined,
    };
  }

  private async evaluateSample(target: RuleTarget, timeoutMs: number): Promise<{ msgId: string; alert: RuleAlert }> {
    const messages = sampleTransactions();
    const msgId = msgIdOf(messageFor(messages, target.txtp)) ?? '';
    await messages.reduce(async (previous, message) => {
      await previous;
      await this.submit(message);
    }, Promise.resolve());
    return { msgId, alert: await this.waitForEvaluation(msgId, timeoutMs) };
  }

  private async evaluatedMessage(msgId: string, target: RuleTarget): Promise<{ transaction: Message; DataCache: Record<string, unknown> }> {
    const evaluated = await this.tazama.evaluation(msgId);
    const transaction = evaluated?.transaction as Message | undefined;
    if (!transaction) throw new Error(`Tazama has not evaluated a message with id ${msgId}`);
    if (transaction.TxTp !== target.txtp) {
      throw new Error(`${msgId} is a ${transaction.TxTp}; rule ${ruleRef(target)} handles ${target.txtp}`);
    }
    return { transaction, DataCache: evaluated?.dataCache ?? {} };
  }

  private async submit(message: Message): Promise<void> {
    const response = await fetch(`${this.tazama.tmsUrl}/v1/evaluate/iso20022/${message.TxTp}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`TMS rejected the ${message.TxTp}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
    await sleep(500);
  }

  private async waitForEvaluation(msgId: string, timeoutMs: number): Promise<RuleAlert> {
    const alert = await poll(Date.now() + timeoutMs, async () => {
      const found = await this.tazama.evaluation(msgId);
      return found?.report.tadpResult ? found : undefined;
    });
    if (!alert) throw new Error(`No evaluation for ${msgId} within ${Math.round(timeoutMs / 1000)} s`);
    return alert;
  }
}
