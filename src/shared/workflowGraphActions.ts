export type WorkflowGraphAction = 'pause' | 'resume' | 'retry' | 'cancel';
export interface WorkflowGraphActionOptions {
  nodeId?: string;
  revision?: number;
}
