import React, { type PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StoreProvider, useSideDockRequests, useUiStore, useWorkspaceEditRequests, useAgentPanelRequests } from '../../src/renderer/src/store';
import { useCommandSlot } from '../../src/renderer/src/hooks/useCommandSlot';

const wrapper = ({ children }: PropsWithChildren) => <StoreProvider>{children}</StoreProvider>;

it('delivers a pending command once even when subscription and posting queue delivery together', async () => {
  const seen = vi.fn();
  const { result } = renderHook(() => useCommandSlot<string>());
  await act(async () => {
    result.current.post('superseded');
    result.current.post('latest');
    result.current.subscribe(seen);
  });
  expect(result.current.value).toBe('latest');
  expect(seen.mock.calls).toEqual([['latest']]);

  await act(async () => {
    result.current.post('cleared');
    result.current.clear();
  });
  expect(result.current.value).toBeNull();
  expect(seen.mock.calls).toEqual([['latest']]);
});

it('coalesces side dock commands and drops a request cleared before delivery', async () => {
  const seen = vi.fn();
  const { result } = renderHook(() => {
    const { requestShowWorkspace, clearSideDockRequest } = useUiStore();
    useSideDockRequests(request => {
      seen(request.nonce);
      clearSideDockRequest();
    });
    return { requestShowWorkspace, clearSideDockRequest };
  }, { wrapper });

  await act(async () => {
    result.current.requestShowWorkspace();
    result.current.requestShowWorkspace();
  });
  expect(seen.mock.calls).toEqual([[2]]);
  await act(async () => {
    result.current.requestShowWorkspace();
    result.current.clearSideDockRequest();
  });
  expect(seen.mock.calls).toEqual([[2]]);
});


it('工作区编辑请求合并为最新目标，清除后不再投递', async () => {
  const seen = vi.fn();
  const { result } = renderHook(() => {
    const { requestWorkspaceEdit, clearWorkspaceEditRequest } = useUiStore();
    useWorkspaceEditRequests(request => { seen(request.workspaceId); clearWorkspaceEditRequest(); });
    return { requestWorkspaceEdit, clearWorkspaceEditRequest };
  }, { wrapper });
  await act(async () => { result.current.requestWorkspaceEdit('old'); result.current.requestWorkspaceEdit('new'); });
  expect(seen.mock.calls).toEqual([['new']]);
  await act(async () => { result.current.requestWorkspaceEdit('cancelled'); result.current.clearWorkspaceEditRequest(); });
  expect(seen.mock.calls).toEqual([['new']]);
});

it('调度面板请求保留最新工作区和用途，清除后不投递', async () => {
  const seen = vi.fn();
  const { result } = renderHook(() => {
    const { requestAgentPanel, clearAgentPanelRequest } = useUiStore();
    useAgentPanelRequests(request => seen(request.workspaceId, request.purpose));
    return { requestAgentPanel, clearAgentPanelRequest };
  }, { wrapper });
  await act(async () => { result.current.requestAgentPanel('old'); result.current.requestAgentPanel('new', 'memory'); });
  expect(seen.mock.calls).toEqual([['new', 'memory']]);
  await act(async () => { result.current.requestAgentPanel('cancelled'); result.current.clearAgentPanelRequest(); });
  expect(seen.mock.calls).toEqual([['new', 'memory']]);
});
