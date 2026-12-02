import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatSurfaceView } from '../../src/renderer/src/chatSurface/ChatSurfaceView';
import { useAgentSessionSurface } from '../../src/renderer/src/chatSurface/agentSessionSurface';
import { ensureOrchestratorHistory, getOrchestratorSurface } from '../../src/renderer/src/chatSurface/orchestratorSurface';
import { SchedulerConversation } from '../../src/renderer/src/panels/SchedulerConversation';
import { StoreProvider } from '../../src/renderer/src/store';
import type { GuiChatMessage } from '../../src/shared/guiWorker';
import type { ChatMessage } from '../../src/shared/types';
import { currentApiMock } from './helpers/api-mock';
import { mockHistoryRange } from './helpers/chat-history-mock';
import { overrideGuiHistory } from './helpers/gui-history-range';

const messages: ChatMessage[] = [
  { id: 'u1', role: 'user', content: '查看会话进度', createdAt: 100 },
  { id: 'a1', role: 'assistant', content: '任务已经完成', createdAt: 200 }
];
const workspaceId = 'ws-orch-fork';

function WorkerConversation(): React.JSX.Element {
  const surface = useAgentSessionSurface({ sessionId: 'worker-fork', visible: true, runtimeId: 'pi' });
  return <ChatSurfaceView surface={surface} workspaceId={workspaceId} />;
}

describe('聊天消息操作条的分叉入口', () => {
  it('调度会话的用户和助手消息都不提供分叉', async () => {
    mockHistoryRange(currentApiMock(), async () => messages);
    const surface = getOrchestratorSurface(workspaceId);
    render(
      <StoreProvider>
        <SchedulerConversation surface={surface} />
      </StoreProvider>
    );
    act(() => ensureOrchestratorHistory(workspaceId));

    await screen.findByText('查看会话进度');
    await screen.findByText('任务已经完成');
    expect(surface.getSnapshot().busy).toBe(false);
    expect(screen.queryAllByRole('button', { name: '分叉会话' })).toHaveLength(0);
    expect(surface.caps.fork).toBe(false);
    expect(surface.actions.fork).toBeUndefined();
  });

  it('GUI Worker 保留用户和助手消息的分叉，并使用被点击消息的 ID', async () => {
    const api = currentApiMock();
    const guiMessages: GuiChatMessage[] = [
      { id: 'u1', role: 'user', parts: [{ kind: 'text', text: '查看会话进度' }], ts: 100 },
      { id: 'a1', role: 'assistant', parts: [{ kind: 'text', text: '任务已经完成' }], ts: 200 }
    ];
    overrideGuiHistory(api, async () => ({ messages: guiMessages, mode: 'default', busy: false }));
    api.override('agentSession.fork', async () => ({ ok: true }));
    const user = userEvent.setup();
    render(
      <StoreProvider>
        <WorkerConversation />
      </StoreProvider>
    );

    const buttons = await screen.findAllByRole('button', { name: '分叉会话' });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[1]!);
    await waitFor(() => expect(api.mockOf('agentSession.fork')).toHaveBeenCalledWith('worker-fork', 'a1'));
  });
});
