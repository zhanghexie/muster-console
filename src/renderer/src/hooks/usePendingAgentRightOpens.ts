import { useCallback, useEffect, useRef } from 'react';
import { activeRightTab, rightContentKey, visibleRightTabs, type RightWorkspaceModel } from '../../../shared/rightWorkspace';
import type { AgentRightOpenResult } from '../rightPanelState';

type Request = { key: string; expected?: string; scope: string; focus: boolean; existing: boolean };
type Pending = Request & { resolve: (result: AgentRightOpenResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };

/** Own pending agent tab-open confirmations until the model commits or their scope ends. */
export function usePendingAgentRightOpens(model: RightWorkspaceModel, scope: string) {
  const requests = useRef(new Set<Pending>());
  const track = useCallback((request: Request): Promise<AgentRightOpenResult> => new Promise((resolve, reject) => {
    const pending: Pending = { ...request, resolve, reject, timer: setTimeout(() => {
      requests.current.delete(pending);
      reject(new Error('Panel open result is unknown; inspect the panel before retrying'));
    }, 5000) };
    requests.current.add(pending);
  }), []);
  useEffect(() => {
    for (const pending of requests.current) {
      if (pending.scope !== scope) {
        clearTimeout(pending.timer); requests.current.delete(pending);
        pending.reject(new Error('Panel open outcome is unknown after the workspace changed'));
        continue;
      }
      const tab = visibleRightTabs(model).find(item => rightContentKey(item.content) === pending.key);
      if (!tab || (pending.expected && JSON.stringify(tab.content) !== pending.expected) || (pending.focus && activeRightTab(model)?.id !== tab.id)) continue;
      clearTimeout(pending.timer); requests.current.delete(pending);
      pending.resolve({ tabId: tab.id, existing: pending.existing, selected: activeRightTab(model)?.id === tab.id });
    }
  }, [model, scope]);
  useEffect(() => () => {
    for (const pending of requests.current) {
      clearTimeout(pending.timer); pending.reject(new Error('Panel open outcome is unknown after panel closed'));
    }
    requests.current.clear();
  }, []);
  return track;
}
