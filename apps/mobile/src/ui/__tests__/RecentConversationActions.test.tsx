/// <reference types="jest" />

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert, Animated, Modal } from 'react-native';
import type { MobileModel, MobileThreadRef } from '../../model';
import { Recent } from '../Home';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);

const desk: MobileThreadRef = { hostId: 'desk', kind: 'agent', id: 'shared' };
const other: MobileThreadRef = { ...desk, hostId: 'other' };
const conversation = { target: { kind: 'agent' as const, id: 'shared' }, workspaceId: 'shared',
  workspaceName: '调度', title: '同名会话', phase: 'idle' as const, updatedAt: 100, hasMessages: true };

function makeModel() {
  return {
    ready: true, refreshing: false, recent: [desk, other], pinnedRecent: [desk], unreadRecent: [other],
    devices: [
      { id: 'desk', name: '工作电脑', platform: 'darwin', state: 'online', agents: [conversation], conversations: [] },
      { id: 'other', name: '家里电脑', platform: 'darwin', state: 'online', agents: [conversation], conversations: [] },
    ],
    openThread: jest.fn(async () => {}), removeRecent: jest.fn(async () => {}), setRecentPinned: jest.fn(async () => {}),
    refresh: jest.fn(async () => {}), pair: jest.fn(async () => {}), removeHost: jest.fn(async () => {}),
    retryHost: jest.fn(async () => {}), closeThread: jest.fn(), loadOlder: jest.fn(async () => {}),
    send: jest.fn(async () => {}), approve: jest.fn(async () => {}), answer: jest.fn(async () => {}),
    draftText: () => undefined, rememberDraftText: () => {},
  } satisfies MobileModel;
}

function Scenario({ model }: { model: MobileModel }) {
  const { colors } = useMobileTheme();
  return <Recent model={model} colors={colors} open={model.openThread} pair={() => {}} contacts={() => {}} settings={() => {}} />;
}

beforeEach(() => {
  jest.spyOn(Animated, 'timing').mockImplementation(() => ({
    start: complete => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
});
afterEach(() => jest.restoreAllMocks());

test('opens actionable long-press menus with host-scoped pin and unread labels', async () => {
  const model = makeModel();
  render(<Scenario model={model} />);
  expect(screen.getByTestId('unread-other-agent-shared')).toBeOnTheScreen();
  expect(screen.queryByTestId('unread-desk-agent-shared')).toBeNull();
  expect(screen.getByLabelText('同名会话，工作电脑，已置顶')).toBeOnTheScreen();
  expect(screen.getByLabelText('同名会话，家里电脑，未读')).toBeOnTheScreen();
  expect(screen.queryByTestId('recent-close')).toBeNull();

  fireEvent(screen.getByTestId('recent-other-shared'), 'longPress');
  expect(screen.getByTestId('recent-actions')).toBeOnTheScreen();
  expect(model.openThread).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByRole('button', { name: '置顶' })));
  expect(model.setRecentPinned).toHaveBeenCalledWith(other, true);
  expect(screen.queryByTestId('recent-actions')).toBeNull();

  fireEvent(screen.getByTestId('recent-desk-shared'), 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
  await act(async () => fireEvent.press(screen.getByRole('button', { name: '取消置顶' })));
  expect(model.setRecentPinned).toHaveBeenLastCalledWith(desk, false);
});

test('close immediately removes the exact conversation and hardware back dismisses the menu', async () => {
  const model = makeModel();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  render(<Scenario model={model} />);
  fireEvent(screen.getByTestId('recent-other-shared'), 'longPress');
  fireEvent(screen.UNSAFE_getByType(Modal), 'requestClose');
  expect(screen.queryByTestId('recent-actions')).toBeNull();
  expect(model.removeRecent).not.toHaveBeenCalled();

  fireEvent(screen.getByTestId('recent-other-shared'), 'longPress');
  await act(async () => fireEvent.press(screen.getByTestId('recent-close')));
  expect(model.removeRecent).toHaveBeenCalledWith(other);
  expect(alert).not.toHaveBeenCalled();
  expect(screen.queryByTestId('recent-actions')).toBeNull();
});

test('an immediate removal failure is shown after the long-press menu closes', async () => {
  const model = makeModel();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  model.removeRecent.mockRejectedValueOnce(new Error('本机写入失败'));
  render(<Scenario model={model} />);
  fireEvent(screen.getByTestId('recent-other-shared'), 'longPress');
  await act(async () => fireEvent.press(screen.getByTestId('recent-close')));

  expect(model.removeRecent).toHaveBeenCalledWith(other);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('无法从最近对话移除', '本机写入失败');
  expect(screen.queryByTestId('recent-actions')).toBeNull();
  expect(screen.getByTestId('recent-other-shared')).toBeOnTheScreen();
});

test('unread, actionable and desktop-only states are independent in the row and accessibility label', () => {
  const model = makeModel();
  const devices = model.devices.map((device, index) => ({
    ...device, agents: [{ ...conversation, board: { state: 'question' as const, group: 'needsYou' as const,
      since: 1, desktopOnly: index ? undefined : true as const } }],
  }));
  render(<Scenario model={{ ...model, devices }} />);
  expect(screen.getByLabelText('同名会话，工作电脑，已置顶，回电脑')).toBeOnTheScreen();
  expect(screen.getByLabelText('同名会话，家里电脑，未读，待答复')).toBeOnTheScreen();
  expect(screen.getByText('待答复')).toBeOnTheScreen();
  expect(screen.getByText('回电脑')).toBeOnTheScreen();
});

test('removal offers one temporary undo after success and reports failed restoration', async () => {
  jest.useFakeTimers();
  try {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const undo = jest.fn(async () => { throw new Error('恢复写入失败'); });
    render(<Scenario model={{ ...makeModel(), removeRecent: async () => undo }} />);
    const remove = async () => {
      fireEvent(screen.getByTestId('recent-desk-shared'), 'longPress');
      await act(async () => fireEvent.press(screen.getByRole('button', { name: '从最近对话移除' })));
    };
    await remove();
    expect(screen.getByTestId('recent-undo')).toBeOnTheScreen();
    act(() => jest.advanceTimersByTime(7000));
    expect(screen.queryByTestId('recent-undo')).toBeNull();
    await remove();
    await act(async () => fireEvent.press(screen.getByTestId('recent-undo')));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('无法恢复最近对话', '恢复写入失败');
  } finally { jest.useRealTimers(); }
});
