import { describe, expect, it } from '@jest/globals';
import { reasonOf, ruleNetworkMap, ruleTypology, within } from '../../src/services/rule-pipeline/rule-target';
import { msgIdOf, sampleTransactions } from '../../src/services/rule-pipeline/rule-samples';

const config = {
  id: '021@4.0.0',
  cfg: '4.0.0',
  config: {
    bands: [{ subRuleRef: '.01' }, { subRuleRef: '.02' }],
    exitConditions: [{ subRuleRef: '.x00' }, { subRuleRef: '.x01', reason: 'Insufficient transaction history' }],
  },
};
const target = { ruleId: '021', version: '4.0.0', tenantId: 'DEFAULT', txtp: 'pacs.002.001.12', config };
const eventFlow = { id: 'EFRuP@4.0.0', cfg: 'none' };

describe('rule typology and network map', () => {
  it('weighs exit conditions at zero and outcomes in order, and joins the event-flow processor', () => {
    const typology = ruleTypology(target, eventFlow);

    expect(typology).toMatchObject({ id: 'typology-processor', cfg: 'trs-021@4.0.0', tenantId: 'DEFAULT', expression: ['Add', 'v021at400at400'] });
    expect(typology.rules[0].wghts).toEqual([
      { ref: '.err', wght: 0 },
      { ref: '.x00', wght: 0 },
      { ref: '.x01', wght: 0 },
      { ref: '.01', wght: 100 },
      { ref: '.02', wght: 200 },
    ]);
    expect(typology.rules[1]).toMatchObject({ id: 'EFRuP@4.0.0', cfg: 'none', termId: 'vEFRuPat400atnone' });
    expect(typology.workflow).toEqual({ alertThreshold: 200, interdictionThreshold: 400, flowProcessor: 'EFRuP@4.0.0' });
    expect(ruleTypology({ ...target, config: { id: 'c@1.0.0', cfg: '1.0.0', config: { cases: { alternative: { subRuleRef: '.00' }, expressions: [{ subRuleRef: '.01' }] } } } }).rules).toHaveLength(1);
  });

  it('routes the transaction type of the rule to its typology only', () => {
    const map = ruleNetworkMap(target, ruleTypology(target, eventFlow));

    expect(map).toMatchObject({ active: true, cfg: '1.0.0', tenantId: 'DEFAULT' });
    expect(map.messages).toEqual([
      {
        id: 'pacs.002.001.12@1.0.0',
        cfg: '1.0.0',
        txTp: 'pacs.002.001.12',
        typologies: [{ id: 'typology-processor', cfg: 'trs-021@4.0.0', rules: [{ id: '021@4.0.0', cfg: '4.0.0' }, eventFlow] }],
      },
    ]);
  });

  it('gives up on work that takes longer than its time', async () => {
    await expect(within(Promise.resolve('done'), 1000, 'too slow')).resolves.toBe('done');
    await expect(within(new Promise(() => undefined), 10, 'too slow')).rejects.toThrow('too slow');
  });

  it("explains a result with the rule config's reason when the rule sent none", () => {
    expect(reasonOf(config, { subRuleRef: '.x01' })).toBe('Insufficient transaction history');
    expect(reasonOf(config, { subRuleRef: '.err', reason: 'boom' })).toBe('boom');
    expect(reasonOf(config, { subRuleRef: '.99' })).toBeUndefined();
  });

  it('builds a pacs.008 and the pacs.002 that settles it', () => {
    const messages = sampleTransactions(new Date('2026-01-01T00:00:00.000Z'));
    const [pacs008, pacs002] = messages as Array<Record<string, any>>;

    expect(messages.map((m) => m.TxTp)).toEqual(['pacs.008.001.10', 'pacs.002.001.12']);
    expect(pacs002.FIToFIPmtSts.TxInfAndSts.OrgnlEndToEndId).toBe(pacs008.FIToFICstmrCdtTrf.CdtTrfTxInf.PmtId.EndToEndId);
    expect(pacs002.FIToFIPmtSts.TxInfAndSts.TxSts).toBe('ACCC');
    expect(pacs002.FIToFIPmtSts.GrpHdr.CreDtTm).toBe('2026-01-01T00:00:01.000Z');
    expect(msgIdOf(messages[1])).toBe(pacs002.FIToFIPmtSts.GrpHdr.MsgId);
  });
});
