export const WORKFLOW_OUTPUT_TOOL_IDS = ['workflow.submitOutput', 'workflow.readOutput'] as const;

export function isWorkflowOutputTool(id: string): boolean {
  return WORKFLOW_OUTPUT_TOOL_IDS.some(toolId => id === toolId);
}

export function hasWorkflowOutputProtocol(meta?: Record<string, unknown>): boolean {
  return meta?.workflowOutputProtocol === 'explicit-v1';
}
