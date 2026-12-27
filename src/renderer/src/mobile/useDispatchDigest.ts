/**
 * 调度 Agent 摘要（L2 置顶卡）：低频采样而不是订阅热流——orchestrator 流式
 * 期间 store 每帧都在变（rAF 合批），列表页若 useSyncExternalStore 直订会跟着
 * 满帧重渲。这里 1.5s 轮询快照（busy + 末条消息预览），进 L3 对话页才订阅实况。
 */
import { previewSource } from '../../../shared/markdownPreview';
import { useInterval } from '../hooks/useInterval';
import { useScopedState } from '../hooks/useScopedState';
import { getOrchestratorSurface } from '../chatSurface/orchestratorSurface';
import { useChatStore } from '../store';
import type { SchedulerStatus } from '../../../shared/schedulerStatus';
import type { BoardSummary } from '../../../shared/boardNext';
import { dispatchItem } from './sessionStatus';

export interface DispatchDigest {
  board: BoardSummary;
  preview: string;
}

function readDigest(wsId: string, status?: SchedulerStatus): DispatchDigest {
  const { last, board } = dispatchItem(getOrchestratorSurface(wsId).getSnapshot(), status);
  const text = last?.content?.trim() || last?.parts?.filter(p => p.kind === 'text').map(p => p.text).join(' ') || '';
  // The one-line card clips the rendered text. Cutting at 80 raw characters
  // can turn a short link label into a visible, incomplete URL.
  return { board, preview: board.desktopOnly ? '' : previewSource(text.trim()) };
}

export function useDispatchDigest(wsId: string | null): DispatchDigest {
  const { schedulerByWs } = useChatStore();
  const [digest, setDigest] = useScopedState<DispatchDigest>([wsId], {
    board: { state: 'idle', group: 'other', since: 0 }, preview: ''
  });
  useInterval(wsId ? 1500 : null, () => {
    if (wsId) setDigest(readDigest(wsId, schedulerByWs?.[wsId]));
  }, { immediate: true, restartKey: wsId });
  return digest;
}
