import { renderHook } from '@testing-library/react';
import { initialRightWorkspace, reduceRightWorkspace } from '../../src/shared/rightWorkspace';
import { useAgentCenterFileSurface } from '../../src/renderer/src/hooks/useAgentCenterFileSurface';
import { readAgentCenterFile, releaseAgentCenterFile } from '../../src/renderer/src/rightPanelState';

it('中栏文件注册按工作区校验并在卸载时注销读取与释放接口', () => {
  const model = { current: reduceRightWorkspace(initialRightWorkspace('ws', 'session'), { type: 'hydrate', workspaceId: 'ws' }) };
  const panel = { current: { ready: true, configWorkspaceId: 'ws' as string | null } };
  const view = renderHook(() => useAgentCenterFileSurface(model, panel, vi.fn()));
  expect(readAgentCenterFile('ws', 'missing')).toBeNull();
  expect(() => readAgentCenterFile('other', 'missing')).toThrow('requested workspace');
  expect(() => releaseAgentCenterFile('other', 'missing', '')).toThrow('requested workspace');
  view.unmount();
  expect(() => readAgentCenterFile('ws', 'missing')).toThrow('unavailable or ambiguous');
  expect(() => releaseAgentCenterFile('ws', 'missing', '')).toThrow('unavailable or ambiguous');
});
