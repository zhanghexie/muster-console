import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
export type RecordingStatus = { sessionId: string; enabled?: boolean; error?: 'read' | 'write' };
/** Subscribe before reading so a newer recording event wins over the initial snapshot. */
export function useRecordingSnapshot(sessionId: string | undefined, revision: MutableRefObject<number>, setStatus: Dispatch<SetStateAction<RecordingStatus | undefined>>): void {
  useEffect(() => {
    if (!sessionId) return;
    const query = ++revision.current;
    const off = window.api.on('modelRequests:recordingChanged', event => {
      if (event.sessionId !== sessionId) return;
      revision.current++;
      setStatus(event);
    });
    void window.api.agentSession.modelRequestRecording(sessionId).then(enabled => {
      if (query === revision.current) setStatus({ sessionId, enabled });
    }, () => { if (query === revision.current) setStatus({ sessionId, error: 'read' }); });
    return () => { revision.current++; off(); };
  }, [sessionId, revision, setStatus]);
}
