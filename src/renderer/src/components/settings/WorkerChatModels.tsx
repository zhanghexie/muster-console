import React from 'react';
import type { AppConfig, AgentRuntimeEntry } from '../../../../shared/types';
import { HarnessModelSelectionPanel } from './HarnessModelSelectionPanel';
import { ModelParametersPanel } from './ModelParametersPanel';

/** Filtering and parameter scopes share the same engine catalog, including the ACP preset identity. */
export function WorkerChatModels({ cfg, set, runtime, agentId, active }: { cfg: AppConfig; set: (patch: Partial<AppConfig>) => void;
  runtime: AgentRuntimeEntry; agentId?: string; active: boolean }): React.JSX.Element {
  return <div className="worker-chat-models">
    <HarnessModelSelectionPanel cfg={cfg} runtimeId={runtime.id} agentId={agentId} active={active} compact>
      {models => <ModelParametersPanel cfg={cfg} set={set} runtimes={[runtime]} focused={{ runtimeId: runtime.id, agentId, models }}/>}
    </HarnessModelSelectionPanel>
  </div>;
}
