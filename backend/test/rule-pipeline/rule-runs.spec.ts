import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { RuleAlert } from '../../src/services/rule-pipeline/rule-pipeline.types';
import { replayNetworkMap, RuleRunner } from '../../src/services/rule-pipeline/rule-runs';
import { msgIdOf } from '../../src/services/rule-pipeline/rule-samples';

const config = {
  id: '021@4.0.0',
  cfg: '4.0.0',
  config: {
    bands: [{ subRuleRef: '.01' }, { subRuleRef: '.02' }],
    exitConditions: [{ subRuleRef: '.x00' }, { subRuleRef: '.x01', reason: 'Insufficient transaction history' }],
  },
};
const target = { ruleId: '021', version: '4.0.0', tenantId: 'DEFAULT', txtp: 'pacs.002.001.12', config };

describe('RuleRunner', () => {
  const evaluation = jest.fn<(msgId: string) => Promise<RuleAlert | undefined>>();
  const runner = (): RuleRunner => new RuleRunner({ tmsUrl: 'http://tms:3000', natsUtilsUrl: 'http://nats-utilities:4000', evaluation });
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  let routes: Record<string, (body?: unknown) => { status: number; body?: unknown }>;
  const realFetch = global.fetch;
  const tms = (): Array<{ TxTp: string }> => calls.filter((c) => c.url.startsWith('http://tms')).map((c) => c.body as { TxTp: string });

  beforeEach(() => {
    jest.clearAllMocks();
    evaluation.mockResolvedValue(undefined);
    calls.length = 0;
    routes = {
      'POST http://tms:3000/v1/evaluate/iso20022/pacs.008.001.10': () => ({ status: 200, body: { message: 'Transaction is valid' } }),
      'POST http://tms:3000/v1/evaluate/iso20022/pacs.002.001.12': () => ({ status: 200, body: { message: 'Transaction is valid' } }),
    };
    global.fetch = jest.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      const route = routes[`${method} ${url}`];
      const { status, body: reply } = route ? route(body) : { status: 404, body: { message: 'no route' } };
      return new Response(reply === undefined ? '' : JSON.stringify(reply), { status });
    }) as typeof fetch;
  });

  afterEach(() => {
    global.fetch = realFetch;
  });

  it('replays to just this rule under a typology that Tazama has no config for, so no evaluation follows', () => {
    expect(replayNetworkMap(target).messages).toEqual([
      { id: 'pacs.002.001.12@1.0.0', cfg: '1.0.0', txTp: 'pacs.002.001.12', typologies: [{ id: 'typology-processor', cfg: 'trs-run-021@4.0.0', rules: [{ id: '021@4.0.0', cfg: '4.0.0' }] }] },
    ]);
  });

  it('replays an evaluated message, with its data cache, to the rule and returns its result', async () => {
    const transaction = { TxTp: 'pacs.002.001.12', TenantId: 'DEFAULT', FIToFIPmtSts: { GrpHdr: { MsgId: 'm1' } } };
    evaluation.mockResolvedValue({ transaction, dataCache: { cdtrAcctId: 'c1' }, report: {} });
    routes['POST http://nats-utilities:4000/natsPublish'] = () => ({
      status: 200,
      body: { message: 'Transaction is valid', data: { transaction, ruleResult: { id: '021@4.0.0', subRuleRef: '.x01', prcgTm: 7 } } },
    });

    const result = await runner().runRule(target, 'm1');

    expect(evaluation).toHaveBeenCalledWith('m1');
    expect(result).toMatchObject({ kind: 'rule', ok: true, msgId: 'm1', reason: 'Insufficient transaction history' });
    expect(result.result).toEqual({ id: '021@4.0.0', subRuleRef: '.x01', prcgTm: 7 });
    const published = calls.find((c) => c.url.endsWith('/natsPublish'))?.body as Record<string, any>;
    expect(published).toMatchObject({ awaitReply: true, destination: 'sub-rule-021@4.0.0', consumer: 'pub-rule-021@4.0.0', functionName: 'trs-run-021' });
    expect(published.message).toMatchObject({ transaction, DataCache: { cdtrAcctId: 'c1' }, networkMap: replayNetworkMap(target) });
  });

  it('runs a transaction end to end, then replays it straight to the rule, and returns both results', async () => {
    evaluation.mockImplementation(async () => ({
      transaction: tms()[1],
      dataCache: {},
      report: { status: 'NALT', tadpResult: { typologyResult: [{ cfg: 'trs-021@4.0.0', result: 0, ruleResults: [{ id: '021@4.0.0', subRuleRef: '.x01' }] }] } },
    }));
    routes['POST http://nats-utilities:4000/natsPublish'] = (body) => ({
      status: 200,
      body: { data: { transaction: (body as { message: { transaction: unknown } }).message.transaction, ruleResult: { subRuleRef: '.x01' } } },
    });

    const { e2e, rule } = await runner().run(target);

    expect(tms().map((m) => m.TxTp)).toEqual(['pacs.008.001.10', 'pacs.002.001.12']);
    const msgId = msgIdOf(tms()[1] as never);
    expect(e2e).toMatchObject({ kind: 'e2e', ok: true, msgId, result: { subRuleRef: '.x01' } });
    expect(rule).toMatchObject({ kind: 'rule', ok: true, msgId, result: { subRuleRef: '.x01' } });
  });

  it('keeps the end-to-end result when the replay to the rule fails', async () => {
    evaluation.mockImplementation(async () => ({
      transaction: tms()[1],
      report: { status: 'NALT', tadpResult: { typologyResult: [{ cfg: 'trs-021@4.0.0', ruleResults: [{ id: '021@4.0.0', subRuleRef: '.x01' }] }] } },
    }));
    routes['POST http://nats-utilities:4000/natsPublish'] = () => ({ status: 500, body: 'down' });

    const { e2e, rule } = await runner().run(target);

    expect(e2e).toMatchObject({ kind: 'e2e', ok: true });
    expect(rule).toMatchObject({ kind: 'rule', ok: false, error: expect.stringContaining('nats-utilities answered HTTP 500') });
  });

  it('refuses to replay a message that was never evaluated, of another type, or answered by another transaction', async () => {
    await expect(runner().runRule(target, 'nope')).rejects.toThrow('Tazama has not evaluated a message with id nope');

    evaluation.mockResolvedValue({ transaction: { TxTp: 'pacs.008.001.10' }, report: {} });
    await expect(runner().runRule(target, 'm8')).rejects.toThrow('m8 is a pacs.008.001.10; rule 021@4.0.0 handles pacs.002.001.12');

    evaluation.mockResolvedValue({ transaction: { TxTp: 'pacs.002.001.12', FIToFIPmtSts: { GrpHdr: { MsgId: 'm1' } } }, report: {} });
    routes['POST http://nats-utilities:4000/natsPublish'] = () => ({
      status: 200,
      body: { data: { transaction: { FIToFIPmtSts: { GrpHdr: { MsgId: 'other' } } }, ruleResult: { subRuleRef: '.01' } } },
    });
    await expect(runner().runRule(target, 'm1')).rejects.toThrow('another transaction arrived first');
  });

  it('sends a pacs.008 and pacs.002 through TMS and finds the rule in the evaluation', async () => {
    evaluation.mockResolvedValueOnce(undefined).mockResolvedValue({
      report: {
        status: 'NALT',
        tadpResult: { typologyResult: [{ cfg: 'trs-021@4.0.0', result: 0, ruleResults: [{ id: '021@4.0.0', subRuleRef: '.x01' }] }] },
      },
    });

    const result = await runner().endToEnd(target, 10_000);

    expect(tms().map((m) => m.TxTp)).toEqual(['pacs.008.001.10', 'pacs.002.001.12']);
    expect(result).toMatchObject({
      kind: 'e2e',
      ok: true,
      result: { id: '021@4.0.0', subRuleRef: '.x01' },
      reason: 'Insufficient transaction history',
      alert: { report: { status: 'NALT', tadpResult: { typologyResult: [{ cfg: 'trs-021@4.0.0', result: 0 }] } } },
    });
    expect(result.msgId).toBe(msgIdOf(tms()[1] as never));
    expect(evaluation).toHaveBeenCalledWith(result.msgId);
  });

  it('fails the end-to-end run when TMS rejects the message or the rule is missing from the evaluation', async () => {
    routes['POST http://tms:3000/v1/evaluate/iso20022/pacs.008.001.10'] = () => ({ status: 400, body: 'Invalid' });
    await expect(runner().endToEnd(target, 10_000)).rejects.toThrow('TMS rejected the pacs.008.001.10: HTTP 400');

    routes['POST http://tms:3000/v1/evaluate/iso20022/pacs.008.001.10'] = () => ({ status: 200 });
    evaluation.mockResolvedValue({ report: { status: 'NALT', tadpResult: { typologyResult: [{ cfg: '999-901-902@4.0.0', ruleResults: [] }] } } });
    await expect(runner().endToEnd(target, 10_000)).rejects.toThrow('has no result from 021@4.0.0 (typologies: 999-901-902@4.0.0)');
  });
});
