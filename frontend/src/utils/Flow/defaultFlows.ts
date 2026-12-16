import type { Node } from '@xyflow/react';
import { RESET_FLOW_PAYLOAD, RESET_TEST_CASE_PAYLOAD } from '../Constants';
import { generateTestCaseCode, generateTypeScriptCode } from './CodeGenerator';
import { validateTypeScriptCode } from './codeValidator';
import { transformApiFlowData, type ApiEdge, type ApiNode } from './FlowTransformers';
import { transformRuleRequestToCode } from './transformRuleRequest';

export interface RuleGlobals {
  RuleConfig?: unknown;
  RuleRequest?: unknown;
}

export interface SavedFlow {
  flow_json: unknown;
  ts_file_base64: string;
  status: 'pass' | 'fail';
}

export const withRuleGlobals = (nodes: Node[], globals: RuleGlobals): Node[] =>
  nodes.map((node) => {
    const params = (node.data.params as Record<string, string> | undefined) ?? {};
    if (node.data.nodeType === 'RuleConfigFactory' && globals.RuleConfig) {
      return { ...node, data: { ...node.data, params: { ...params, ruleConfigData: JSON.stringify(globals.RuleConfig) } } };
    }
    if (node.data.nodeType === 'RuleRequestFactory' && globals.RuleRequest) {
      return { ...node, data: { ...node.data, params: { ...params, ruleRequestData: transformRuleRequestToCode(globals.RuleRequest) } } };
    }
    return node;
  });

const savedFlow = (flowJson: unknown, tsCode: string): SavedFlow => ({
  flow_json: flowJson,
  ts_file_base64: btoa(unescape(encodeURIComponent(tsCode))),
  status: validateTypeScriptCode(tsCode).isValid ? 'pass' : 'fail',
});

export const defaultRuleFlow = (txtp?: string): SavedFlow => {
  const flow = transformApiFlowData(RESET_FLOW_PAYLOAD.nodes as ApiNode[], RESET_FLOW_PAYLOAD.edges as ApiEdge[]);
  return savedFlow(RESET_FLOW_PAYLOAD, generateTypeScriptCode(flow.nodes, flow.edges, flow.nestedFlows, txtp));
};

export const defaultTestFlow = (globals?: RuleGlobals): SavedFlow => {
  const flow = transformApiFlowData(RESET_TEST_CASE_PAYLOAD.nodes as ApiNode[], RESET_TEST_CASE_PAYLOAD.edges as ApiEdge[]);
  const nodes = globals ? withRuleGlobals(flow.nodes, globals) : flow.nodes;
  return savedFlow(RESET_TEST_CASE_PAYLOAD, generateTestCaseCode(nodes, flow.edges));
};
