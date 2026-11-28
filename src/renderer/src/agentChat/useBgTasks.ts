import { useEffect, useState } from 'react';
import type { BgTaskRecord } from '../../../shared/backgroundTasks';
import type { GuiChatMessage } from '../../../shared/guiWorker';

export interface BgTasksState {
  tasks: BgTaskRecord[];
  messagesByTask: Record<string, GuiChatMessage[]>;
}

/** Own the session snapshot and live stream together so late snapshots cannot overwrite pushes. */
export function useBgTasks(sessionId: string, wantMessages = true): BgTasksState {
  const [state, setState] = useState<BgTasksState & { sessionId: string }>({ sessionId, tasks: [], messagesByTask: {} });
  useEffect(() => {
    let alive = true, taskRevision = 0, messageRevision = 0;
    setState({ sessionId, tasks: [], messagesByTask: {} });
    const off = window.api.on('agentSession:bgTask', payload => {
      if (!payload || payload.sessionId !== sessionId) return;
      if (payload.kind === 'snapshot') {
        taskRevision++;
        setState(previous => ({ ...previous, tasks: payload.tasks }));
      } else {
        messageRevision++;
        setState(previous => ({ ...previous, messagesByTask: { ...previous.messagesByTask, [payload.taskId]: payload.messages } }));
      }
    });
    const initialTasks = taskRevision, initialMessages = messageRevision;
    void window.api.bgTasks.list(sessionId).then(result => {
      if (!alive || !result) return;
      setState(previous => ({ ...previous, tasks: taskRevision === initialTasks ? result.tasks ?? [] : previous.tasks,
        messagesByTask: messageRevision === initialMessages ? result.messages ?? {} : previous.messagesByTask }));
    });
    return () => { alive = false; off(); };
  }, [sessionId]);
  useEffect(() => {
    if (!wantMessages) return;
    let alive = true, changed = false;
    const off = window.api.on('agentSession:bgTask', payload => { if (payload?.sessionId === sessionId && payload.kind !== 'snapshot') changed = true; });
    void window.api.bgTasks.subscribeMessages(sessionId, true);
    void window.api.bgTasks.list(sessionId).then(result => {
      if (alive && !changed && result?.messages) setState(previous => ({ ...previous, messagesByTask: result.messages }));
    });
    return () => { alive = false; off(); void window.api.bgTasks.subscribeMessages(sessionId, false); };
  }, [sessionId, wantMessages]);
  return state.sessionId === sessionId ? state : { tasks: [], messagesByTask: {} };
}
