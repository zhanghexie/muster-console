/** Workspace identity is retained through browser history and split references. */
function parseWorkflowSelection(selection: string, prefix: string): { workspaceId: string; id: string } | null {
  if (!selection.startsWith(prefix)) return null;
  const parts = selection.slice(prefix.length).split('/');
  if (parts.length !== 2) return null;
  try {
    const [workspaceId, id] = parts.map(decodeURIComponent);
    return workspaceId.trim() && id.trim() ? { workspaceId, id } : null;
  } catch { return null; }
}
export function parseWorkflowRunSelection(selection: string): { workspaceId: string; runId: string } | null {
  const route = parseWorkflowSelection(selection, 'workflow-run:');
  return route && { workspaceId: route.workspaceId, runId: route.id };
}
export function parseWorkflowDefinitionSelection(selection: string): { workspaceId: string; workflowId: string } | null {
  const route = parseWorkflowSelection(selection, 'workflow-definition:');
  return route && { workspaceId: route.workspaceId, workflowId: route.id };
}
export function workflowRunOwner(selection: string): string | undefined {
  return parseWorkflowRunSelection(selection)?.workspaceId ?? parseWorkflowDefinitionSelection(selection)?.workspaceId;
}
export function workflowRunSelection(workspaceId: string, runId: string): `workflow-run:${string}` {
  return `workflow-run:${encodeURIComponent(workspaceId)}/${encodeURIComponent(runId)}`;
}
export function workflowDefinitionSelection(workspaceId: string, workflowId: string): `workflow-definition:${string}` {
  return `workflow-definition:${encodeURIComponent(workspaceId)}/${encodeURIComponent(workflowId)}`;
}
