import { renderHook } from '@testing-library/react';
import { initialRightWorkspace, reduceRightWorkspace } from '../../src/shared/rightWorkspace';
import { useAgentRightPanelCommands } from '../../src/renderer/src/hooks/useAgentRightPanelControl';
import { openAgentRightContent } from '../../src/renderer/src/rightPanelState';

it('agent 右侧打开按当前工作区校验，资源卸载后注销入口', async () => {
  const model = reduceRightWorkspace(initialRightWorkspace('ws', 's'), { type: 'hydrate', workspaceId: 'ws' });
  const options = {
    modelRef: { current: model }, panelReadRef: { current: { ready: true, configWorkspaceId: 'ws' } },
    dispatch: vi.fn(), sessionsRef: { current: [] }, runtimesRef: { current: [] }, requestScopeRef: { current: 'scope' },
    trackAgentOpen: vi.fn(), transitioning: false, full: false, operation: { current: null }, snap: false,
    splitBody: { current: null }, navigation: {}, split: {}
  } as unknown as Parameters<typeof useAgentRightPanelCommands>[0];
  const view = renderHook(() => useAgentRightPanelCommands(options));
  const content = { kind: 'git' as const, repoPath: '/repo' };
  await expect(openAgentRightContent('other', content)).rejects.toThrow('requested workspace');
  view.unmount();
  expect(() => openAgentRightContent('ws', content)).toThrow('unavailable or ambiguous');
});
