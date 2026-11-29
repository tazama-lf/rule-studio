import { RESET_FLOW_PAYLOAD, RESET_TEST_CASE_PAYLOAD } from '../../../src/utils/Constants';
import { defaultRuleFlow, defaultTestFlow } from '../../../src/utils/Flow/defaultFlows';
import { setApiNodes } from '../../../src/utils/Flow/nodeTemplateService';

const customTestNode = {
  id: 32,
  node_json: {
    name: 'Custom Test',
    type: 'function',
    label: 'Custom Test',
    inputs: [{ key: 'testCode', type: 'code', label: 'Test Code', required: true }],
    handles: { source: true, target: true },
    category: 'test_case_generation',
    node_type: 'CustomTest',
    default_data: {},
    code_template: '${params.testCode}',
  },
};

const decode = (base64: string): string => decodeURIComponent(escape(atob(base64)));

describe('default flows', () => {
  it('generate a rule that needs only bands and exit conditions in its config', () => {
    setApiNodes([]);

    const flow = defaultRuleFlow('pacs.002.001.12');
    const code = decode(flow.ts_file_base64);

    expect(flow.flow_json).toBe(RESET_FLOW_PAYLOAD);
    expect(code).toContain("throw new Error('Invalid config provided - bands not provided')");
    expect(code).toContain("throw new Error('Invalid config provided - exitConditions not provided')");
    expect(code).toContain('const value = 0;');
    expect(code).toContain('return determineOutcome(value, ruleConfig, ruleRes);');
    expect(code).not.toContain('tolerance');
  });

  it('generate tests that run on the rule config they are given', () => {
    setApiNodes([customTestNode]);

    const flow = defaultTestFlow({ RuleConfig: { id: '902@4.0.0', cfg: '4.0.0', config: { bands: [], exitConditions: [] } } });
    const code = decode(flow.ts_file_base64);

    expect(flow.flow_json).toBe(RESET_TEST_CASE_PAYLOAD);
    expect(code).toContain("id: '902@4.0.0'");
    expect(code).toContain("test('returns the band for a value of 0'");
    expect(code).toContain("test('throws without bands'");
    expect(code).toContain("test('throws without exit conditions'");
    expect(code).not.toContain('tolerance');
    expect(code).not.toContain('FIToFIPmtSts');
  });
});
