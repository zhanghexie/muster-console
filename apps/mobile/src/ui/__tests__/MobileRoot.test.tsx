/// <reference types="jest" />

import { act, fireEvent, render, renderAsync, screen, waitFor, within } from '@testing-library/react-native';
import * as Haptics from 'expo-haptics';
import * as SecureStore from 'expo-secure-store';
import { AccessibilityInfo, Alert, Animated, Appearance, AppState, DeviceEventEmitter, Dimensions, FlatList, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, Text } from 'react-native';
import { MOBILE_WORKSPACE_AVATAR_PREFIX, type MobileConversation, type MobileMessage } from '@muster/mobile-protocol';
import { notificationToken } from '../../taskAlerts';
import { UnconfirmedActionError, type MobileDevice, type MobileModel, type MobileOpenThread, type MobileThreadRef } from '../../model';
import { mobileWorkspaceIconSource } from '../../workspaceIcons';
import { applyMobileLanguage } from '../../i18n';
import { systemLocale } from '../../systemLocale';
import { MobileRoot } from '../MobileRoot';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-status-bar', () => ({ StatusBar: ({ style }: { style: string }) => {
  const { View } = require('react-native');
  return <View testID="system-status-bar" accessibilityValue={{ text: style }} />;
} }));
let mockSystemAppearance: 'light' | 'dark';
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => mockSystemAppearance }));
jest.mock('react-native-safe-area-context', () => {
  const safeArea = jest.requireActual('react-native-safe-area-context/jest/mock').default;
  const metrics = safeArea.initialWindowMetrics;
  return { ...safeArea, initialWindowMetrics: { ...metrics, insets: { ...metrics.insets, top: 24 } } };
});
jest.mock('expo-camera', () => ({
  CameraView: (props: object) => {
    const React = jest.requireActual('react');
    const { View } = jest.requireActual('react-native');
    return React.createElement(View, { ...props, testID: 'test-camera' });
  },
  useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn()],
}));
// MobileMotion and ThreadInteractions cover the native layout gate. In this
// suite the test renderer has no real viewport, so signal its ready frame.
jest.mock('../Thread', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { ThreadScreen } = jest.requireActual<typeof import('../Thread')>('../Thread');
  return { ThreadScreen: (props: Parameters<typeof ThreadScreen>[0]) => {
    const reported = React.useRef(false);
    React.useLayoutEffect(() => {
      if (!reported.current && (!props.thread.loading || props.thread.data)) {
        reported.current = true;
        props.onInitialViewportReady?.();
      }
    }, [props.onInitialViewportReady, props.thread.data, props.thread.loading]);
    return <ThreadScreen {...props} onInitialViewportReady={undefined} />;
  } };
});

// Native frames belong to MobileMotion.test. Settle them synchronously here so
// the functional screen tests do not depend on the host runner's frame clock.
beforeEach(() => {
  // Keep VirtualizedList batch callbacks on the same clock as interaction assertions.
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  mockSystemAppearance = 'light';
  jest.spyOn(Animated, 'timing').mockImplementation((_value, _config) => ({
    start: (complete) => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const updatedAt = Date.UTC(2026, 11, 2, 7);
const work: MobileConversation = { target: { kind: 'worker', id: 'shared' }, title: '排查连接', workspaceId: 'p', workspaceName: '产品', phase: 'needs_you', updatedAt };
const recent: MobileConversation = { target: { kind: 'agent', id: 'p' }, title: '产品调度', workspaceId: 'p', workspaceName: '产品', phase: 'idle', board: { group: 'done', state: 'reply', since: updatedAt }, updatedAt, preview: '发布准备好了。' };
const hosts: MobileDevice[] = [
  { id: 'desk', name: '工作电脑', platform: 'darwin', state: 'online', agents: [recent, { ...recent, target: { kind: 'agent', id: 'new' }, title: '从未对话', updatedAt: 0, preview: undefined }], conversations: [work] },
  { id: 'remote', name: '家里电脑', platform: 'win32', state: 'offline', agents: [{ ...recent, title: '个人调度', preview: '草稿可以继续。' }], conversations: [{ ...work, title: '已归档会话', archived: true, phase: 'done' }] },
];

function makeModel(overrides: Partial<MobileModel> = {}) {
  const devices = overrides.devices ?? hosts;
  const drafts = new Map<string, string>();
  const threadKey = ({ hostId, kind, id }: MobileThreadRef) => JSON.stringify([hostId, kind, id]);
  return {
    ready: true, refreshing: false, devices,
    recent: devices.flatMap(device => device.agents.filter(agent => !!agent.preview && agent.updatedAt > 0)
      .map(agent => ({ hostId: device.id, ...agent.target }))),
    refresh: jest.fn(async () => {}), pair: jest.fn(async () => {}), removeHost: jest.fn(async () => {}),
    removeRecent: jest.fn(async () => {}),
    retryHost: jest.fn(async () => {}), openThread: jest.fn(async () => {}), closeThread: jest.fn(),
    loadOlder: jest.fn(async () => {}), send: jest.fn(async () => {}), approve: jest.fn(async () => {}), answer: jest.fn(async () => {}),
    draftText: ref => drafts.get(threadKey(ref)),
    rememberDraftText: (ref, text) => { drafts.set(threadKey(ref), text); },
    ...overrides,
  } satisfies MobileModel;
}

function opened(hostId: string, kind: 'agent' | 'worker' = 'worker', messages: MobileMessage[] = []): MobileOpenThread {
  const conversation = kind === 'agent' ? recent : work;
  const ref: MobileThreadRef = { ...conversation.target, hostId };
  return { ref, hostName: hostId === 'desk' ? '工作电脑' : '家里电脑', loading: false,
    data: { ...conversation, type: 'thread', messages, canSend: true } };
}

test('a confirmed send is followed by live processing and clears when the desktop reply finishes', async () => {
  const thread = opened('desk', 'agent');
  const model = makeModel({ thread });
  const view = render(<MobileRoot model={model} />);
  expect(screen.queryByText('处理中…')).toBeNull();
  fireEvent.changeText(screen.getByTestId('composer-input'), '请检查构建');
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(model.send).toHaveBeenCalledWith(thread.ref, '请检查构建');
  expect(screen.queryByText('处理中…')).toBeNull();

  view.rerender(<MobileRoot model={{ ...model, thread: { ...thread, delivery: 'sent' } }} />);
  expect(screen.getByText('电脑已收到')).toBeOnTheScreen();

  const messages: MobileMessage[] = [{ id: 'user', role: 'user', text: '请检查构建', createdAt: updatedAt }];
  function show(next: MobileOpenThread = thread) {
    view.rerender(<MobileRoot model={{ ...model, thread: { ...next, data: { ...thread.data!, messages: [...messages] } } }} />);
  }
  show({ ...thread, turnState: 'processing' });
  expect(within(screen.getByTestId('composer-dock')).getByText('处理中…')).toBeOnTheScreen();
  expect(screen.queryByText('电脑已收到')).toBeNull();
  messages.push({ id: 'reply', role: 'assistant', text: '构建通过。', createdAt: updatedAt + 1 });
  show({ ...thread, turnState: 'processing' });
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  show({ ...thread, turnState: 'idle' });
  expect(screen.queryByText('处理中…')).toBeNull();
  expect(screen.getByText('构建通过。')).toBeOnTheScreen();
});

test('waiting, failure, manual stop and a lost connection replace the processing indicator', () => {
  const thread = { ...opened('desk'), turnState: 'processing' as const };
  const model = makeModel({ thread });
  const view = render(<MobileRoot model={model} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();

  const waiting = opened('desk', 'worker', [{
    id: 'ask', role: 'assistant', text: '', createdAt: updatedAt,
    question: { id: 'permission', text: '可以继续吗？', status: 'pending', options: [{ label: '继续', value: 'yes' }] },
  }]);
  view.rerender(<MobileRoot model={{ ...model, thread: { ...waiting, turnState: 'waiting' } }} />);
  expect(screen.queryByText('处理中…')).toBeNull();
  expect(within(screen.getByTestId('composer-dock')).getByTestId('question-submit-permission')).toBeOnTheScreen();
  view.rerender(<MobileRoot model={{ ...model, thread: { ...waiting, turnState: 'processing' } }} />);
  expect(screen.queryByText('处理中…')).toBeNull();

  view.rerender(<MobileRoot model={{ ...model, thread }} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  const settled = opened('desk', 'worker', [
    { id: 'failed', role: 'assistant', text: '', createdAt: updatedAt,
      parts: [{ kind: 'notice', tone: 'error', text: '桌面模型请求失败。' }] },
    { id: 'stopped', role: 'assistant', text: '已停止', createdAt: updatedAt + 1,
      parts: [{ kind: 'thinking', text: '内部思考' }, { kind: 'notice', tone: 'info', text: '已停止', outcome: 'stopped' }] },
  ]);
  view.rerender(<MobileRoot model={{ ...model, thread: { ...settled, turnState: 'idle' } }} />);
  expect(screen.queryByText('处理中…')).toBeNull();
  expect(screen.getByText('桌面模型请求失败。')).toBeOnTheScreen();
  expect(screen.getByText('已停止')).toBeOnTheScreen();

  view.rerender(<MobileRoot model={{ ...model, thread }} />);
  const offline: MobileDevice = { ...hosts[0]!, state: 'offline' };
  view.rerender(<MobileRoot model={{ ...model, devices: [offline], thread }} />);
  expect(screen.queryByText('处理中…', { includeHiddenElements: true })).toBeNull();
  expect(screen.getByText('设备离线。恢复连接后可以发送和审批。')).toBeOnTheScreen();
});

test('switching to the same session ID on another host never carries over activity or infers it from the board', () => {
  const thread = { ...opened('desk'), turnState: 'processing' as const };
  const devices = [hosts[0]!, { ...hosts[1]!, state: 'online' as const }];
  const model = makeModel({ thread, devices });
  const view = render(<MobileRoot model={model} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  const cached = opened('remote');
  view.rerender(<MobileRoot model={{ ...model, thread: { ...cached, data: { ...cached.data!, phase: 'working' } } }} />);
  expect(screen.queryByText('处理中…', { includeHiddenElements: true })).toBeNull();
  view.rerender(<MobileRoot model={model} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
});

test('without live fields an older desktop still shows its receipt, notices and question', () => {
  const legacy = opened('desk', 'worker', [
    { id: 'failure', role: 'assistant', text: '', createdAt: updatedAt,
      parts: [{ kind: 'notice', tone: 'error', text: '桌面请求失败。' }] },
    { id: 'stop', role: 'assistant', text: '已停止', createdAt: updatedAt + 1,
      parts: [{ kind: 'notice', tone: 'info', text: '已停止' }] },
  ]);
  const data = { ...legacy.data!, phase: 'working' as const };
  const thread: MobileOpenThread = { ...legacy, data, delivery: 'sent' };
  const model = makeModel({ thread });
  const view = render(<MobileRoot model={model} />);
  expect(screen.queryByText('处理中…')).toBeNull();
  expect(screen.getByText('电脑已收到')).toBeOnTheScreen();
  expect(screen.getByText('桌面请求失败。')).toBeOnTheScreen();
  expect(screen.getByText('已停止')).toBeOnTheScreen();

  const ask: MobileMessage = { id: 'legacy-question', role: 'assistant', text: '', createdAt: updatedAt + 2,
    question: { id: 'legacy-ask', text: '是否继续？', status: 'pending', options: [{ label: '继续', value: 'yes' }] } };
  view.rerender(<MobileRoot model={{ ...model, thread: { ...thread, data: { ...data, messages: [...data.messages, ask] } } }} />);
  expect(screen.getByTestId('question-submit-legacy-ask')).toBeOnTheScreen();
  expect(screen.queryByText('处理中…')).toBeNull();
});

test('recent conversations are schedulers, workspaces are grouped by device, and board filters all conversations', () => {
  const model = makeModel();
  render(<MobileRoot model={model} />);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.getByTestId('recent-feed')).toHaveProp('overScrollMode', 'never');
  expect(screen.getByTestId('recent-desk-p')).toBeOnTheScreen();
  expect(screen.queryByText('从未对话')).toBeNull();
  expect(screen.queryByText('排查连接')).toBeNull();

  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByRole('tab', { name: '工作区' })).toBeSelected();
  expect(screen.getByTestId('contacts-feed')).toHaveProp('overScrollMode', 'never');
  expect(screen.getByText('从未对话')).toBeOnTheScreen();
  expect(screen.getByText('离线')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('contact-remote-p'));
  expect(model.openThread).toHaveBeenCalledWith({ hostId: 'remote', kind: 'agent', id: 'p' });

  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.getByTestId('board-feed')).toHaveProp('overScrollMode', 'never');
  expect(screen.getByText('排查连接')).toBeOnTheScreen();
  expect(screen.getByTestId('board-agent-desk-p')).toBeOnTheScreen();
  expect(screen.getByTestId('board-agent-remote-p')).toBeOnTheScreen();
  expect(screen.queryByText('从未对话')).toBeNull();
  fireEvent.press(screen.getByTestId('board-agent-remote-p'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'remote', kind: 'agent', id: 'p' }, { fromBoard: true });
  expect(screen.queryByText('已归档会话')).toBeNull();
  fireEvent.press(screen.getByTestId('board-filter-archived'));
  expect(screen.getByText('已归档会话')).toBeOnTheScreen();
  expect(screen.queryByText('排查连接')).toBeNull();
  fireEvent.press(screen.getByTestId('worker-remote-shared'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'remote', kind: 'worker', id: 'shared' }, { fromBoard: true });
});

test('recent and board message previews flatten line breaks and truncate after one line', () => {
  const preview = '  第一行\n\n第二行\t第三行  ';
  const model = makeModel({ devices: [{ ...hosts[0], agents: [{ ...recent, preview }] }] });
  render(<MobileRoot model={model} />);
  expect(within(screen.getByTestId('recent-desk-p')).getByText('第一行 第二行 第三行')).toHaveProp('numberOfLines', 1);
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(within(screen.getByTestId('board-agent-desk-p')).getByText('第一行 第二行 第三行')).toHaveProp('numberOfLines', 1);
});

test('board combines device, workspace and status filters without merging equal workspace IDs across hosts', () => {
  const model = makeModel({ devices: [{
    ...hosts[0], conversations: [work, { ...work, target: { kind: 'worker', id: 'elsewhere' }, workspaceId: 'elsewhere',
      workspaceName: '另一个工作区', title: '另一个工作区的会话' }],
  }, hosts[1]] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  fireEvent.press(screen.getByTestId('board-scope-open'));
  const remoteProduct = screen.getByRole('checkbox', { name: '产品，家里电脑' });
  expect(remoteProduct).not.toBeChecked();
  fireEvent.press(remoteProduct);
  expect(screen.getByRole('checkbox', { name: '产品，家里电脑' })).toBeChecked();
  fireEvent.press(screen.getByTestId('board-scope-close'));
  expect(screen.queryByTestId('board-agent-desk-p')).toBeNull();
  expect(screen.getByTestId('board-agent-remote-p')).toBeOnTheScreen();

  fireEvent.press(screen.getByTestId('board-scope-open'));
  fireEvent.press(screen.getByLabelText('工作电脑'));
  expect(screen.queryByRole('checkbox', { name: '产品，家里电脑' })).toBeNull();
  fireEvent.press(screen.getByRole('checkbox', { name: '产品，工作电脑' }));
  fireEvent.press(screen.getByTestId('board-scope-close'));
  expect(screen.getByTestId('board-agent-desk-p')).toBeOnTheScreen();
  expect(screen.queryByTestId('board-agent-remote-p')).toBeNull();
  expect(screen.queryByTestId('worker-desk-elsewhere')).toBeNull();

  fireEvent.press(screen.getByTestId('board-filter-needs_you'));
  expect(screen.queryByTestId('board-agent-desk-p')).toBeNull();
  expect(screen.getByTestId('worker-desk-shared')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('board-scope-open'));
  fireEvent.press(screen.getByTestId('board-scope-reset'));
  expect(screen.getByLabelText('工作电脑')).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: '产品，工作电脑' })).not.toBeChecked();
  fireEvent.press(screen.getByTestId('board-scope-close'));
  expect(screen.getByTestId('board-filter-needs_you')).toBeSelected();
  expect(screen.getByTestId('worker-desk-elsewhere')).toBeOnTheScreen();
});

test('board clears workspace and device choices removed by a full device refresh', () => {
  const model = makeModel();
  const view = render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  fireEvent.press(screen.getByTestId('board-scope-open'));
  fireEvent.press(screen.getByLabelText('工作电脑'));
  fireEvent.press(screen.getByRole('checkbox', { name: '产品，工作电脑' }));
  fireEvent.press(screen.getByTestId('board-scope-close'));
  view.rerender(<MobileRoot model={{ ...model, devices: [hosts[1]] }} />);
  expect(screen.getByTestId('board-agent-remote-p')).toBeOnTheScreen();
  view.rerender(<MobileRoot model={model} />);
  expect(screen.getByTestId('board-agent-remote-p')).toBeOnTheScreen();
  expect(screen.getByTestId('board-agent-desk-p')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('board-scope-open'));
  expect(screen.getByLabelText('工作电脑')).not.toBeChecked();
  expect(screen.getByRole('checkbox', { name: '产品，工作电脑' })).not.toBeChecked();
});

describe('phone language preference', () => {
  const languageKey = 'muster.mobile.language.v1';
  afterEach(() => {
    jest.mocked(systemLocale).mockReturnValue('zh-CN');
    act(() => applyMobileLanguage('system'));
  });

  test('changing the language preserves navigation, persists across launches and leaves desktop data alone', async () => {
    const values = new Map<string, string>();
    jest.spyOn(SecureStore, 'getItemAsync').mockImplementation(async key => values.get(key) ?? null);
    jest.spyOn(SecureStore, 'setItemAsync').mockImplementation(async (key, value) => { values.set(key, value); });
    const device = { ...hosts[0], agents: [{ ...recent, title: '安装更新', preview: '需要你' }] };
    const model = makeModel({ devices: [device] });
    const first = await renderAsync(<MobileRoot model={model} />);
    fireEvent.press(screen.getByTestId('open-settings'));
    expect(screen.getByTestId('language-system')).toBeChecked();
    await act(async () => fireEvent.press(screen.getByRole('radio', { name: 'English' })));
    expect(screen.getByRole('header', { name: 'Settings' })).toBeOnTheScreen();
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeEnabled();
    expect(screen.getByTestId('language-en')).toBeChecked();
    expect(values.get(languageKey)).toBe('en');
    fireEvent.press(screen.getByTestId('detail-back'));
    expect(screen.getByRole('tab', { name: 'Recent chats' })).toBeSelected();
    expect(screen.getByText('1 device online')).toBeOnTheScreen();
    expect(screen.getByText('安装更新')).toBeOnTheScreen();
    expect(screen.getByText('需要你')).toBeOnTheScreen();
    await first.unmountAsync();

    applyMobileLanguage('system');
    const restored = await renderAsync(<MobileRoot model={model} />);
    fireEvent.press(screen.getByTestId('nav-board'));
    expect(screen.getByRole('header', { name: 'Global board' })).toBeOnTheScreen();
    expect(screen.getByText('2 sessions · 1 device')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Needs your input, 1 item' })).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('board-scope-open'));
    expect(screen.getByRole('header', { name: 'Filter board' })).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('board-scope-close'));
    fireEvent.press(screen.getByTestId('nav-contacts'));
    expect(screen.getByRole('button', { name: 'Add device' })).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('add-device'));
    expect(screen.getByText('Connect your computer')).toBeOnTheScreen();
    expect(screen.getByTestId('pair-paste-input')).toHaveProp('placeholder', 'Paste the link from your computer');
    fireEvent.press(screen.getByTestId('detail-back'));
    fireEvent.press(screen.getByTestId('nav-recent'));
    fireEvent.press(screen.getByTestId('open-settings'));
    await act(async () => fireEvent.press(screen.getByTestId('language-system')));
    expect(values.get(languageKey)).toBe('system');
    expect(screen.getByRole('header', { name: '设置' })).toBeOnTheScreen();
    await restored.unmountAsync();
  });

  test('a system locale change updates an open thread without losing the draft or translating agent text', async () => {
    const subscriptions = jest.spyOn(AppState, 'addEventListener').mockClear();
    jest.mocked(systemLocale).mockReturnValue('en-US');
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(null);
    const thread = opened('desk', 'worker', [
      { id: 'reply', role: 'assistant', text: '加载更早消息', createdAt: updatedAt },
      { id: 'ask', role: 'assistant', text: '', createdAt: updatedAt,
        question: { id: 'overlap', text: '可以保留两场吗？', status: 'pending', options: [{ label: '允许', value: 'allow' }] } },
    ]);
    const model = makeModel({ thread });
    await renderAsync(<MobileRoot model={model} />);
    expect(screen.getByText('Online')).toBeOnTheScreen();
    expect(screen.getByText('Reply needed')).toBeOnTheScreen();
    expect(screen.getByText('加载更早消息')).toBeOnTheScreen();
    expect(screen.getByText('允许')).toBeOnTheScreen();
    expect(screen.getByText('Send answer')).toBeOnTheScreen();
    fireEvent.changeText(screen.getByTestId('composer-input'), 'Draft {{name}}');
    jest.mocked(systemLocale).mockReturnValue('zh-Hans');
    act(() => {
      for (const [event, listener] of subscriptions.mock.calls) if (event === 'change') listener('active');
    });
    expect(screen.getByText('提交回答')).toBeOnTheScreen();
    expect(screen.getByTestId('composer-input')).toHaveProp('value', 'Draft {{name}}');
  });

  test('a failed save leaves the persisted language selected and a failed read uses the system locale', async () => {
    jest.mocked(systemLocale).mockReturnValue('en-GB');
    jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValue(new Error('Unavailable'));
    jest.spyOn(SecureStore, 'setItemAsync').mockRejectedValue(new Error('Unavailable'));
    await renderAsync(<MobileRoot model={makeModel({ devices: [] })} />);
    expect(screen.getByText('Add your first device')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('open-settings'));
    expect(screen.getByText('Couldn’t load your saved language.')).toBeOnTheScreen();
    await act(async () => fireEvent.press(screen.getByTestId('language-zh-CN')));
    expect(screen.getByText('Couldn’t save your language. Try again.')).toBeOnTheScreen();
    expect(screen.getByTestId('language-system')).toBeChecked();
    expect(screen.getByTestId('language-zh-CN')).toBeEnabled();
  });
});

test('the Settings entry persists explicit appearance and resumes live system appearance', async () => {
  const preferences = new Map<string, string>();
  const setNative = jest.spyOn(Appearance, 'setColorScheme').mockImplementation(() => {});
  jest.spyOn(SecureStore, 'getItemAsync').mockImplementation(async key => preferences.get(key) ?? null);
  const save = jest.spyOn(SecureStore, 'setItemAsync').mockImplementation(async (key, value) => { preferences.set(key, value); });
  const model = makeModel();
  const app = <MobileRoot model={model} additionalSettings={<Text>应用更新</Text>} />;
  const first = await renderAsync(app);
  fireEvent.press(screen.getByRole('button', { name: '设置' }));
  expect(screen.getByRole('header', { name: '设置' })).toBeOnTheScreen();
  expect(screen.getByText('应用更新')).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: '跟随系统' })).toBeChecked();
  await act(async () => fireEvent.press(screen.getByRole('radio', { name: '深色' })));
  expect(screen.getByRole('radio', { name: '深色' })).toBeChecked();
  expect(screen.getByTestId('mobile-settings')).toHaveStyle({ backgroundColor: '#141414' });
  expect(screen.getAllByTestId('system-status-bar').every(bar => bar.props.accessibilityValue.text === 'light')).toBe(true);
  expect(setNative).toHaveBeenLastCalledWith('dark');
  expect(save).toHaveBeenLastCalledWith('muster.mobile.appearance.v1', 'dark');
  await first.unmountAsync();

  const restored = await renderAsync(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('open-settings'));
  expect(screen.getByRole('radio', { name: '深色' })).toBeChecked();
  await act(async () => fireEvent.press(screen.getByRole('radio', { name: '浅色' })));
  expect(screen.getByRole('radio', { name: '浅色' })).toBeChecked();
  expect(setNative).toHaveBeenLastCalledWith('light');
  await act(async () => fireEvent.press(screen.getByRole('radio', { name: '跟随系统' })));
  expect(setNative).toHaveBeenLastCalledWith('unspecified');
  expect(screen.getByTestId('mobile-settings')).toHaveStyle({ backgroundColor: '#F6F6F6' });
  mockSystemAppearance = 'dark';
  await restored.rerenderAsync(<MobileRoot model={model} />);
  expect(screen.getByTestId('mobile-settings')).toHaveStyle({ backgroundColor: '#141414' });
  fireEvent.press(screen.getByTestId('detail-back'));
  expect(screen.queryByTestId('mobile-settings')).toBeNull();
  expect(screen.getByTestId('nav-recent')).toBeSelected();
});

test('an appearance write failure leaves the current theme selected', async () => {
  jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(null);
  jest.spyOn(SecureStore, 'setItemAsync').mockRejectedValue(new Error('Unavailable'));
  await renderAsync(<MobileRoot model={makeModel()} />);
  fireEvent.press(screen.getByTestId('open-settings'));
  await act(async () => fireEvent.press(screen.getByRole('radio', { name: '深色' })));
  expect(screen.getByText('外观未能保存，请重试。')).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: '跟随系统' })).toBeChecked();
  expect(screen.getByRole('radio', { name: '深色' })).toBeEnabled();
});

test.each(['ios', 'android'] as const)('%s long press still opens recent actions without haptics and removal preserves Contacts and Board', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const unavailable = new Error('Haptics unavailable');
  const impact = jest.spyOn(Haptics, 'impactAsync').mockRejectedValue(unavailable);
  const android = jest.spyOn(Haptics, 'performAndroidHapticsAsync').mockRejectedValue(unavailable);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const removeRecent = jest.fn<Promise<void>, [MobileThreadRef]>()
    .mockRejectedValueOnce(new Error('本机写入失败')).mockResolvedValue(undefined);
  const model = makeModel({ removeRecent });
  const view = render(<MobileRoot model={model} />);
  const openCloseAction = () => {
    expect(screen.queryByTestId('recent-close')).toBeNull();
    fireEvent(screen.getByTestId('recent-desk-p'), 'longPress');
    return act(async () => fireEvent.press(screen.getByTestId('recent-close')));
  };
  await openCloseAction();
  if (os === 'ios') expect(impact).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Light);
  else expect(android).toHaveBeenCalledWith(Haptics.AndroidHaptics.Long_Press);
  expect(model.openThread).not.toHaveBeenCalled();
  expect(removeRecent).toHaveBeenCalledTimes(1);
  expect(removeRecent).toHaveBeenLastCalledWith({ hostId: 'desk', kind: 'agent', id: 'p' });
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('无法从最近对话移除', '本机写入失败');
  expect(screen.getByTestId('recent-desk-p')).toBeOnTheScreen();

  alert.mockClear();
  await openCloseAction();
  expect(removeRecent).toHaveBeenCalledTimes(2);
  expect(alert).not.toHaveBeenCalled();
  view.rerender(<MobileRoot model={{ ...model, recent: model.recent.filter(ref => ref.hostId !== 'desk') }} />);
  expect(screen.queryByTestId('recent-desk-p')).toBeNull();
  expect(screen.getByTestId('recent-remote-p')).toBeOnTheScreen();

  fireEvent.press(screen.getByTestId('nav-contacts'));
  fireEvent.press(screen.getByTestId('contact-desk-p'));
  expect(model.openThread).toHaveBeenCalledWith({ hostId: 'desk', kind: 'agent', id: 'p' });
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.getByTestId('board-agent-desk-p')).toBeOnTheScreen();
});

test('primary tabs have their own headings and contacts show built-in and host workspace avatars', async () => {
  const builtin = 'builtin-workspace:development';
  const customId = 'custom-avatar';
  const customUri = 'file:///mock-cache/workspace-avatar.png';
  const loadWorkspaceAvatar = jest.fn(async () => customUri);
  const model = makeModel({ loadWorkspaceAvatar, devices: [{ ...hosts[0], agents: [
    { ...recent, icon: builtin },
    { ...recent, target: { kind: 'agent', id: 'design' }, workspaceId: 'design', title: '设计调度',
      icon: `${MOBILE_WORKSPACE_AVATAR_PREFIX}${customId}`, updatedAt: 0, preview: undefined },
  ] }] });
  render(<MobileRoot model={model} />);
  expect(screen.getByRole('header', { name: '最近对话' })).toBeOnTheScreen();
  expect(screen.queryByText(/^Muster$/i)).toBeNull();

  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByRole('header', { name: '工作区' })).toBeOnTheScreen();
  expect(screen.queryByText(/^Muster$/i)).toBeNull();
  const bundled = within(screen.getByTestId('contact-desk-p')).getByTestId('workspace-avatar', { includeHiddenElements: true });
  expect(bundled).toHaveProp('source', mobileWorkspaceIconSource(builtin));
  const custom = await within(screen.getByTestId('contact-desk-design')).findByTestId('workspace-avatar', { includeHiddenElements: true });
  expect(custom).toHaveProp('source', { uri: customUri });
  expect(loadWorkspaceAvatar).toHaveBeenCalledTimes(1);
  expect(loadWorkspaceAvatar).toHaveBeenCalledWith('desk', 'design', customId);

  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.getByRole('header', { name: '全局看板' })).toBeOnTheScreen();
  expect(screen.queryByText(/^Muster$/i)).toBeNull();
});

test('the host verdict overrides stale progress, distinguishes old done, and keeps archived results in both views', () => {
  const worker = (id: string, board?: MobileConversation['board']): MobileConversation => ({
    ...work, target: { kind: 'worker', id }, title: id, phase: 'done', preview: '旧的完成声明', board, archived: board?.archived,
  });
  const device: MobileDevice = {
    ...hosts[0], state: 'offline', syncedAt: updatedAt, agents: [{ ...recent,
      boardQueue: { workspaceId: 'p', queued: 2, starting: 1, since: updatedAt } }],
    conversations: [
      worker('report', { group: 'working', state: 'blocked', since: updatedAt, failed: 1 }),
      worker('decision', { group: 'needsYou', state: 'review', desktopOnly: true, since: updatedAt }),
      worker('legacy'), worker('passed', { group: 'done', state: 'accepted', archived: true, since: updatedAt + 1 }),
      worker('partial', { group: 'attention', state: 'partial', merged: 1, total: 2, since: updatedAt })
    ]
  };
  render(<MobileRoot model={makeModel({ devices: [device] })} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  const report = within(screen.getByTestId('worker-desk-report'));
  expect(report.getByText('检查未通过')).toBeOnTheScreen();
  expect(report.getByText('1 项必需检查未通过')).toBeOnTheScreen();
  expect(report.queryByText('旧的完成声明')).toBeNull();
  expect(report.getByText(/上次同步/)).toBeOnTheScreen();
  expect(screen.getByText(/2 项排队中 · 1 项启动中/)).toBeOnTheScreen();
  expect(screen.getByText('请在电脑端处理')).toBeOnTheScreen();
  expect(screen.getByText('已报完成，未核验')).toBeOnTheScreen();
  expect(screen.getByText('当前电脑未提供核验信息')).toBeOnTheScreen();
  expect(screen.getAllByTestId('worker-desk-passed')).toHaveLength(1);
  fireEvent.press(screen.getByTestId('board-attention'));
  expect(screen.getByText('1/2 个仓库已完成合入')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('board-filter-archived'));
  expect(screen.getByText('已验收')).toBeOnTheScreen();
  expect(screen.getAllByTestId('worker-desk-passed')).toHaveLength(1);
});

test('a submitted delivery shows the pending scheduler status and opens the original thread', () => {
  const submitted: MobileConversation = { ...work, phase: 'idle',
    board: { state: 'stored', group: 'working', since: updatedAt } };
  const model = makeModel({ devices: [{ ...hosts[0], agents: [], conversations: [submitted] }] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  const card = screen.getByTestId('worker-desk-shared');
  expect(within(card).getByText('待调度处理')).toBeOnTheScreen();
  expect(card.props.accessibilityLabel).toContain('待调度处理');
  fireEvent.press(card);
  expect(model.openThread).toHaveBeenCalledWith({ hostId: 'desk', kind: 'worker', id: 'shared' }, { fromBoard: true });
});

test('board Markdown keeps the card as the only tap target and gives it a readable label', () => {
  const formatted: MobileConversation = { ...work, phase: 'idle', title: '检查 **键盘**',
    board: { state: 'reply', group: 'done', since: updatedAt },
    preview: '按 `Esc`，**已完成。**参见[说明](https://example.org) ![截图](https://example.org/img)' };
  const model = makeModel({ devices: [{ ...hosts[0], agents: [], conversations: [formatted] }] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  const card = screen.getByTestId('worker-desk-shared');
  expect(card.props.accessibilityLabel).toContain('检查 键盘');
  expect(card.props.accessibilityLabel).toContain('按 Esc，已完成。参见说明 截图');
  expect(within(card).queryByRole('link')).toBeNull();
  expect(within(card).queryByRole('image')).toBeNull();
  fireEvent.press(within(card).getByText('Esc'));
  expect(model.openThread).toHaveBeenCalledTimes(1);
  expect(model.openThread).toHaveBeenCalledWith({ hostId: 'desk', kind: 'worker', id: 'shared' }, { fromBoard: true });
});

test('the only outstanding exception has a reason and does not trigger an empty board', () => {
  const partial: MobileConversation = { ...work, phase: 'error',
    board: { state: 'partial', group: 'attention', merged: 1, total: 2, since: updatedAt } };
  render(<MobileRoot model={makeModel({ devices: [{ ...hosts[0], agents: [], conversations: [partial] }] })} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.queryByText('没有匹配的会话')).toBeNull();
  const entry = screen.getByTestId('board-attention');
  expect(within(entry).getByText('1 项需核对 · 合入待核对 · 排查连接')).toBeOnTheScreen();
  const filters = screen.UNSAFE_getAllByType(ScrollView).find(view => view.props.testID === 'board-filters')!;
  const reveal = jest.spyOn(filters.instance, 'scrollTo');
  fireEvent(screen.getByTestId('board-filters'), 'layout', { nativeEvent: { layout: { width: 320 } } });
  fireEvent(screen.getByTestId('board-filter-attention'), 'layout', { nativeEvent: { layout: { x: 452, width: 86 } } });
  fireEvent.press(entry);
  expect(reveal).toHaveBeenCalledWith({ x: 335, animated: false });
  expect(screen.getByTestId('board-filter-attention')).toBeSelected();
  expect(screen.getByText('1/2 个仓库已完成合入')).toBeOnTheScreen();
});

test('board replaces an offline approval with the refreshed reply and removes the badge', async () => {
  const waiting: MobileConversation = { ...work, board: { group: 'needsYou', state: 'approval', since: updatedAt } };
  const phone = (state: MobileDevice['state'], row: MobileConversation) => makeModel({ devices: [
    { ...hosts[0], agents: [], conversations: [row], syncedAt: updatedAt, state }
  ] });
  const view = await renderAsync(<MobileRoot model={phone('offline', waiting)} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  const approval = within(screen.getByTestId('worker-desk-shared'));
  expect(approval.getByText('待授权')).toBeOnTheScreen();
  expect(approval.getByText(/上次同步/)).toBeOnTheScreen();
  expect(screen.getByTestId('nav-board').props.accessibilityLabel).toContain('1 项等你处理');
  await view.rerenderAsync(<MobileRoot model={phone('online', { ...work, phase: 'idle',
    board: { group: 'done', state: 'reply', since: updatedAt + 2 }, preview: '已按你的选择继续。' })} />);
  await act(async () => { await jest.advanceTimersByTimeAsync(100); });
  expect(screen.queryByText('待授权')).toBeNull();
  expect(screen.queryByText(/上次同步/)).toBeNull();
  expect(within(screen.getByTestId('worker-desk-shared')).getByText('已回复')).toBeOnTheScreen();
  expect(screen.getByTestId('nav-board').props.accessibilityLabel).toBe('全局看板');
});

test('board separates scheduler and worker IDs on the same device', () => {
  const model = makeModel({ devices: [{
    ...hosts[0],
    agents: [{ ...recent, target: { kind: 'agent', id: work.target.id }, title: '同 ID 调度' }]
  }] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  fireEvent.press(screen.getByTestId('worker-desk-shared'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'desk', kind: 'worker', id: 'shared' }, { fromBoard: true });
  fireEvent.press(screen.getByTestId('board-agent-desk-shared'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'desk', kind: 'agent', id: 'shared' }, { fromBoard: true });
});

test('idle sessions stay reachable in Other sessions without inflating work in progress', () => {
  const idle = { ...work, title: '空闲的工作会话', phase: 'idle' as const };
  render(<MobileRoot model={makeModel({ devices: [{ ...hosts[0], agents: [], conversations: [idle] }] })} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.queryByTestId('board-filter-idle')).toBeNull();
  expect(screen.queryByRole('header', { name: '待处理' })).toBeNull();
  expect(screen.queryByTestId('worker-desk-shared')).toBeNull();
  fireEvent.press(screen.getByTestId('board-filter-other'));
  expect(screen.getByLabelText('空闲的工作会话，空闲，工作电脑')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('board-filter-working'));
  expect(screen.queryByTestId('worker-desk-shared')).toBeNull();
  fireEvent.press(screen.getByTestId('board-filter-needs_you'));
  expect(screen.queryByTestId('worker-desk-shared')).toBeNull();
});

test('identical host names remain distinguishable in contacts, on the board, and while replying', () => {
  const devices = hosts.map(host => ({ ...host, name: 'Muster-PC' }));
  const model = makeModel({ devices });
  const view = render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByLabelText('设备设置，Muster-PC · DESK，在线')).toBeOnTheScreen();
  expect(screen.getByLabelText('设备设置，Muster-PC · REMOTE，离线')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.getByLabelText('排查连接，等待处理，Muster-PC · DESK')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('nav-recent'));
  view.rerender(<MobileRoot model={makeModel({ devices, thread: opened('desk') })} />);
  expect(screen.getByText('等待处理 · Muster-PC · DESK · 产品')).toBeOnTheScreen();
});

test('the narrow large-text recent list gives the title room and preserves the device suffix', () => {
  const measuredWindow = Dimensions.get('window');
  const measuredScreen = Dimensions.get('screen');
  jest.spyOn(Dimensions, 'get').mockImplementation(dimension => dimension === 'window'
    ? { ...measuredWindow, width: 320, fontScale: 1.6 } : measuredScreen);
  const devices = hosts.map(host => ({ ...host, name: 'Muster-PC' }));
  render(<MobileRoot model={makeModel({ devices })} />);
  const heading = screen.getByRole('header', { name: '最近对话' });
  expect(heading).toHaveProp('adjustsFontSizeToFit', true);
  expect(within(screen.getByTestId('page-heading-controls')).getByTestId('open-search')).toBeOnTheScreen();
  expect(heading).toHaveProp('numberOfLines', 1);
  const offline = within(screen.getByTestId('recent-remote-p'));
  expect(offline.getByText('个人调度')).toHaveProp('numberOfLines', 2);
  expect(offline.getByText('Muster-PC · REMOTE')).toHaveProp('ellipsizeMode', 'middle');
  expect(offline.getByText(/ · 离线$/)).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('open-search'));
  expect(screen.getByTestId('destination-search')).toHaveProp('placeholder', '搜索会话');
  expect(screen.getByTestId('destination-search')).toHaveAccessibleName('会话、工作区或设备名');
});

test('opening an invitation populates the contacts pairing sheet and asks for a tap', async () => {
  const model = makeModel();
  const url = 'muster-mobile://pair?prefilled-fixture';
  render(<MobileRoot model={model} incomingInvite={{ url, sequence: 1 }} />);
  expect(screen.getByTestId('pair-paste-input')).toHaveDisplayValue(url);
  expect(model.pair).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByTestId('pair-submit')));
  expect(model.pair).toHaveBeenCalledWith(url);
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
});

test('a pairing link opens over the active conversation and Android Back restores its draft', () => {
  const model = makeModel({ thread: opened('desk') });
  const view = render(<MobileRoot model={model} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '先保留这条草稿');
  const url = 'muster-mobile://pair?new-device';
  view.rerender(<MobileRoot model={model} incomingInvite={{ url, sequence: 1 }} />);
  expect(screen.queryByTestId('composer-input')).toBeNull();
  expect(screen.getByTestId('pair-paste-input')).toHaveDisplayValue(url);
  expect(model.pair).not.toHaveBeenCalled();

  fireEvent(screen.UNSAFE_getByType(Modal), 'requestClose');
  expect(screen.queryByTestId('pair-submit')).toBeNull();
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('先保留这条草稿');
  expect(model.closeThread).not.toHaveBeenCalled();
});

test('first pairing failures include safe transport details and clear them on a new attempt', async () => {
  const offline = Object.assign(new Error('当前网络无法建立直连。'), {
    name: 'MobileConnectionError', diagnostics: {
      stage: '直连握手', route: '国内节点', attempts: 2, totalMs: 7140, signalMs: 90,
      gatherMs: 1050, transportMs: 6000, mapped: true
    }
  });
  const pair = jest.fn<Promise<void>, [string]>().mockRejectedValueOnce(offline).mockRejectedValueOnce(new Error('配对码已过期'));
  render(<MobileRoot model={makeModel({ devices: [], pair })} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  fireEvent.changeText(screen.getByTestId('pair-paste-input'), 'muster-mobile://pair/example');
  await act(async () => fireEvent.press(screen.getByTestId('pair-submit')));
  const details = within(screen.getByTestId('connection-diagnostics'));
  expect(details.getByText(/国内节点 · 直连握手 · 共 7140 ms/)).toBeTruthy();
  expect(details.getByText(/收集候选 1050 ms · 信令 90 ms · 握手 6000 ms/)).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByTestId('pair-submit')));
  expect(screen.queryByTestId('connection-diagnostics')).toBeNull();
  expect(screen.getByText('配对码已过期')).toBeOnTheScreen();
});

test('failed manual pairing keeps the invite and successful retry returns to contacts', async () => {
  const pair = jest.fn<Promise<void>, [string]>().mockRejectedValueOnce(new Error('配对码已过期')).mockResolvedValueOnce(undefined);
  render(<MobileRoot model={makeModel({ devices: [], pair })} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  const input = screen.getByTestId('pair-paste-input');
  const invite = 'muster-mobile://pair/example';
  fireEvent.changeText(input, invite);
  await act(async () => fireEvent.press(screen.getByTestId('pair-submit')));
  expect(screen.getByText('配对码已过期')).toBeOnTheScreen();
  expect(input).toHaveProp('value', invite);
  await act(async () => fireEvent.press(screen.getByTestId('pair-submit')));
  expect(pair).toHaveBeenCalledTimes(2);
  expect(pair).toHaveBeenLastCalledWith(invite);
  expect(screen.queryByTestId('pair-paste-input')).toBeNull();
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
});

test('contacts after pairing exposes the Android lock-screen connection controls and their live state', async () => {
  const disconnected = { available: true, running: false };
  const unpaired = makeModel({ devices: [] });
  const view = render(<MobileRoot model={unpaired} androidConnection={disconnected} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  fireEvent.changeText(screen.getByTestId('pair-paste-input'), 'muster-mobile://pair/example');
  await act(async () => fireEvent.press(screen.getByTestId('pair-submit')));
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.queryByTestId('contact-lock-screen-settings')).toBeNull();

  const paired = makeModel();
  view.rerender(<MobileRoot model={paired} androidConnection={disconnected} />);
  fireEvent.press(screen.getByRole('button', { name: '锁屏保持连接，未开启' }));
  const settings = within(screen.getByTestId('mobile-settings'));
  expect(settings.getByRole('button', { name: '开启锁屏连接' })).toBeEnabled();
  expect(settings.getAllByRole('header').map(header => header.props.children)).toEqual(['设置', '锁屏保持连接', '外观', '语言']);

  view.rerender(<MobileRoot model={paired} androidConnection={{ available: true, running: true }} />);
  expect(settings.getByRole('button', { name: '停止保持连接' })).toBeEnabled();
  fireEvent.press(screen.getByTestId('detail-back'));
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
  expect(screen.getByRole('button', { name: '锁屏保持连接，已开启' })).toBeEnabled();

  view.rerender(<MobileRoot model={paired} />);
  expect(screen.queryByTestId('contact-lock-screen-settings')).toBeNull();
});

test('phone camera hands the QR payload to the same pairing path', async () => {
  const model = makeModel({ devices: [] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-contacts'));
  fireEvent.press(screen.getByTestId('add-device'));
  await act(async () => fireEvent.press(screen.getByTestId('pair-camera')));
  await act(async () => fireEvent(screen.getByTestId('test-camera'), 'barcodeScanned', { data: 'muster-mobile://pair/qr' }));
  expect(model.pair).toHaveBeenCalledTimes(1);
  expect(model.pair).toHaveBeenCalledWith('muster-mobile://pair/qr');
  expect(screen.queryByTestId('test-camera')).toBeNull();
});

test.each([
  ['android', 'height', 24],
  ['ios', 'padding', 0],
] as const)('keeps pairing actions and the thread composer above the %s keyboard', (os, behavior, offset) => {
  const platform = jest.replaceProperty(Platform, 'OS', os);
  try {
    const view = render(<MobileRoot model={makeModel({ devices: [] })} />);
    fireEvent.press(screen.getByTestId('add-first-device'));
    expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe(behavior);
    expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.keyboardVerticalOffset).toBe(offset);
    expect(screen.getByTestId('pair-submit')).toBeOnTheScreen();

    view.rerender(<MobileRoot model={makeModel({ thread: opened('desk') })} />);
    if (os === 'android') {
      expect(screen.getByTestId('android-keyboard-area')).toBeOnTheScreen();
      expect(screen.UNSAFE_queryByType(KeyboardAvoidingView)).toBeNull();
    } else {
      expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe(behavior);
      // The thread is inside the top safe area, but keyboard frames use screen coordinates.
      expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.keyboardVerticalOffset).toBe(24);
    }
    expect(screen.getByTestId('composer-input')).toBeOnTheScreen();
    expect(screen.getByTestId('send-message')).toBeOnTheScreen();
  } finally {
    platform.restore();
  }
});

test('Android thread avoids a visible keyboard and restores the full height when it hides', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    render(<MobileRoot model={makeModel({ thread: opened('desk') })} />);
    const area = screen.getByTestId('android-keyboard-area');
    fireEvent(area, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 760 } } });
    act(() => DeviceEventEmitter.emit('keyboardDidShow', {
      duration: 0, easing: 'keyboard',
      endCoordinates: { screenX: 0, screenY: 520, width: 390, height: 264 },
    }));
    expect(area).toHaveStyle({ paddingBottom: 264 });

    act(() => DeviceEventEmitter.emit('keyboardDidHide', {
      duration: 0, easing: 'keyboard',
      endCoordinates: { screenX: 0, screenY: 760, width: 390, height: 0 },
    }));
    expect(area).toHaveStyle({ paddingBottom: 0 });
    expect(screen.getByTestId('composer-input')).toBeOnTheScreen();
  } finally {
    platform.restore();
  }
});

test.each([false, true])('jumping to the latest message respects scroll position, focus and reduced motion %s', async (reducedMotion) => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(reducedMotion);
  jest.spyOn(FlatList.prototype, 'getNativeScrollRef').mockReturnValue(null);
  const scrollToOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
  const dismissKeyboard = jest.spyOn(Keyboard, 'dismiss');
  const thread = opened('desk', 'worker', [{ id: 'latest', role: 'assistant', text: '最新进度', createdAt: updatedAt }]);
  const model = makeModel({ thread: { ...thread, data: { ...thread.data!, olderThan: 1 } } });
  await renderAsync(<MobileRoot model={model} />);
  const feed = screen.getByTestId('thread-feed');
  expect(feed).toHaveProp('overScrollMode', 'never');
  expect(feed).toHaveProp('bounces', false);
  const scroll = (y: number, viewportHeight = 400, contentHeight = 1_000) => fireEvent.scroll(feed, { nativeEvent: {
    contentOffset: { x: 0, y }, layoutMeasurement: { width: 390, height: viewportHeight },
    contentSize: { width: 390, height: contentHeight },
  } });
  const resize = (height: number) => fireEvent(feed, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } });

  // A native layout event can report the start of an unmeasured feed before
  // it follows to the end. Only an actual drag should leave follow mode.
  scroll(0);
  expect(screen.queryByLabelText('返回最新消息')).toBeNull();
  scroll(600);
  expect(screen.queryByLabelText('返回最新消息')).toBeNull();
  scrollToOffset.mockClear();
  resize(300);
  expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 700 });

  fireEvent(feed, 'scrollBeginDrag');
  scroll(0, 300);
  fireEvent(feed, 'scrollEndDrag', { nativeEvent: {} });
  expect(screen.getByRole('button', { name: '返回最新消息' })).toBeOnTheScreen();
  scrollToOffset.mockClear();
  await act(async () => fireEvent.press(screen.getByTestId('load-older')));
  expect(model.loadOlder).toHaveBeenCalledWith(thread.ref);
  expect(feed.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 1 });
  fireEvent(feed, 'contentSizeChange', 390, 1_500);
  resize(400);
  expect(scrollToOffset).not.toHaveBeenCalled();

  const composer = screen.getByTestId('composer-input');
  fireEvent(composer, 'focus');
  fireEvent.changeText(composer, '保留正在编辑的消息');
  fireEvent.press(screen.getByTestId('thread-jump-latest'));
  expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: !reducedMotion, offset: 1_100 });
  expect(dismissKeyboard).not.toHaveBeenCalled();
  expect(composer).toHaveDisplayValue('保留正在编辑的消息');
  expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
  if (!reducedMotion) {
    scroll(700, 400, 1_500);
    expect(screen.queryByTestId('thread-jump-latest')).toBeNull();
  }
  scroll(1_100, 400, 1_500);
  fireEvent(feed, 'contentSizeChange', 390, 1_525);
  expect(scrollToOffset).toHaveBeenLastCalledWith({ animated: false, offset: 1_125 });
});

test('opening an unmeasured feed scrolls to the native end and bounds alignment retries', () => {
  jest.useFakeTimers();
  try {
    const nativeEnd = jest.fn();
    const nativeScroll = { scrollToEnd: nativeEnd } as unknown as ReturnType<FlatList['getNativeScrollRef']>;
    jest.spyOn(FlatList.prototype, 'getNativeScrollRef').mockReturnValue(nativeScroll);
    const approximatedEnd = jest.spyOn(FlatList.prototype, 'scrollToEnd').mockImplementation(() => {});
    const exactOffset = jest.spyOn(FlatList.prototype, 'scrollToOffset').mockImplementation(() => {});
    const thread = opened('desk', 'worker', [
      { id: 'short', role: 'user', text: '检查历史', createdAt: updatedAt - 5 },
      { id: 'long', role: 'assistant', text: '第一段\n\n第二段\n\n最后一行', createdAt: updatedAt },
    ]);
    render(<MobileRoot model={makeModel({ thread })} />);
    const feed = screen.getByTestId('thread-feed');
    const layout = (height: number) => fireEvent(feed, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } });
    const scroll = (offset: number, viewportHeight: number) => fireEvent.scroll(feed, { nativeEvent: {
      contentOffset: { x: 0, y: offset }, layoutMeasurement: { width: 390, height: viewportHeight },
      contentSize: { width: 390, height: 1_450 },
    } });

    layout(400);
    fireEvent(feed, 'contentSizeChange', 390, 1_450);
    expect(nativeEnd).toHaveBeenCalledTimes(1);
    expect(nativeEnd).toHaveBeenLastCalledWith({ animated: false });
    expect(approximatedEnd).not.toHaveBeenCalled();
    expect(exactOffset).not.toHaveBeenCalled();

    // The last line can be only a few pixels out of view. That still needs
    // alignment even though the user-facing Latest button should stay hidden.
    scroll(1_042, 400);
    act(() => { jest.advanceTimersByTime(200); });
    expect(nativeEnd).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('thread-jump-latest')).toBeNull();

    layout(380);
    scroll(1_070, 380);
    act(() => { jest.advanceTimersByTime(200); });
    expect(nativeEnd).toHaveBeenCalledTimes(4);
  } finally { jest.useRealTimers(); }
});

test('drafts are scoped to the host and failed sends preserve the pending text for retry', async () => {
  const send = jest.fn<Promise<void>, [MobileThreadRef, string]>().mockRejectedValueOnce(new Error('连接中断'));
  const first = opened('desk');
  const second = opened('remote');
  const model = makeModel({ send, devices: hosts.map((host) => ({ ...host, state: 'online' })) });
  const view = render(<MobileRoot model={{ ...model, thread: first }} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '第一台的草稿');
  view.rerender(<MobileRoot model={{ ...model, thread: second }} />);
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '');
  fireEvent.changeText(screen.getByTestId('composer-input'), '第二台的草稿');
  view.rerender(<MobileRoot model={{ ...model, thread: first }} />);
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '第一台的草稿');
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(screen.getByText('连接中断')).toBeOnTheScreen();
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '第一台的草稿');
  send.mockImplementationOnce(async (ref) => {
    model.rememberDraftText(ref, '');
    view.rerender(<MobileRoot model={{ ...model, thread: first }} />);
  });
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(send).toHaveBeenLastCalledWith(first.ref, '第一台的草稿');
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '');
  view.rerender(<MobileRoot model={{ ...model, thread: second }} />);
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '第二台的草稿');
});

test('saved drafts arrive without remounting the input and an unavailable thread clears its previous draft from view', () => {
  const thread = opened('desk');
  const model = makeModel({ thread });
  const view = render(<MobileRoot model={model} />);
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('');
  view.rerender(<MobileRoot model={{ ...model, draftText: () => '手机上保存的内容' }} />);
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('手机上保存的内容');
  fireEvent.changeText(screen.getByTestId('composer-input'), '当前键盘输入');
  view.rerender(<MobileRoot model={{ ...model, draftText: () => '稍后到达的旧草稿' }} />);
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('当前键盘输入');
  view.rerender(<MobileRoot model={{ ...model, thread: { ...thread, data: undefined, draftDenied: true }, draftText: () => undefined }} />);
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('');
});

test('a restored draft can be sent without editing it again', async () => {
  const thread = opened('desk');
  const savedDraft = '之前输入的文字';
  let restored: string | undefined;
  const send = jest.fn<Promise<void>, [MobileThreadRef, string]>();
  const model = makeModel({ thread, send, draftText: () => restored });
  const view = render(<MobileRoot model={model} />);
  expect(screen.getByTestId('send-message')).toBeDisabled();
  restored = savedDraft;
  view.rerender(<MobileRoot model={{ ...model }} />);
  send.mockImplementationOnce(async () => {
    restored = undefined;
    view.rerender(<MobileRoot model={{ ...model }} />);
  });
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(send).toHaveBeenCalledWith(thread.ref, savedDraft);
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('');
});

test('approvals identify the execution host and structured questions send selected values', async () => {
  const thread = opened('desk', 'worker', [
    { id: 'msg-approval', role: 'assistant', text: '在电脑运行检查。', createdAt: updatedAt,
      approval: { id: 'a', title: '运行测试', detail: 'npm test', canApprove: true, canDeny: true, deadlineAt: Date.now() + 900_000 } },
    { id: 'msg-question', role: 'assistant', text: '', createdAt: updatedAt,
      question: { id: 'q', text: '请确认目标', items: [
        { id: 'target', text: '目标', options: [{ label: '预发布', value: 'stage' }] },
        { id: 'note', text: '说明', textInput: {} },
      ] } },
  ]);
  const model = makeModel({ thread });
  render(<MobileRoot model={model} />);
  expect(within(screen.getByTestId('composer-dock')).getByTestId('request-countdown-a')).toBeOnTheScreen();
  expect(within(screen.getByTestId('composer-dock')).getByTestId('approval-allow-a')).toBeOnTheScreen();
  expect(within(screen.getByTestId('thread-feed')).queryByTestId('approval-allow-a')).toBeNull();
  expect(screen.getByText('执行设备 · 工作电脑')).toBeOnTheScreen();
  const body = within(screen.getByTestId('request-body-a'));
  expect(body.getByText('npm test')).toBeOnTheScreen();
  expect(body.queryByTestId('approval-allow-a')).toBeNull();
  expect(body.queryByTestId('approval-deny-a')).toBeNull();
  await act(async () => fireEvent.press(screen.getByTestId('approval-allow-a')));
  expect(model.approve).toHaveBeenCalledWith(thread.ref, 'a', true);
  expect(screen.queryByTestId('approval-allow-a')).toBeNull();
  fireEvent.press(screen.getByTestId('question-option-q-target-stage'));
  fireEvent.press(screen.getByTestId('request-summary-q'));
  expect(screen.getByTestId('request-summary-q')).toBeCollapsed();
  fireEvent.press(screen.getByTestId('request-summary-q'));
  expect(screen.getByTestId('question-option-q-target-stage')).toBeChecked();
  fireEvent.changeText(screen.getByTestId('question-input-q-note'), '回归后发布');
  await act(async () => fireEvent.press(screen.getByTestId('question-submit-q')));
  await waitFor(() => expect(model.answer).toHaveBeenCalledWith(thread.ref, 'q', [
    { id: 'target', selected: ['stage'] },
    { id: 'note', selected: [], custom: '回归后发布' },
  ]));
});

test('question cards accept custom and explicit empty answers and cancel only the selected question', async () => {
  const thread = opened('desk', 'agent', [
    { id: 'respond', role: 'assistant', text: '', createdAt: updatedAt,
      question: { id: 'respond', text: '确认环境', status: 'pending', canAbort: true, items: [
        { id: 'environment', text: '环境', options: [{ label: '预发布', value: 'stage' }] },
        { id: 'note', text: '备注可留空', textInput: { defaultValue: '可修改的预填内容', allowEmpty: true } },
      ] } },
    { id: 'cancel', role: 'assistant', text: '', createdAt: updatedAt,
      question: { id: 'cancel', text: '额外问题', status: 'pending', canAbort: true, items: [
        { id: 'note', text: '补充备注', textInput: {} },
      ] } },
  ]);
  const model = makeModel({ thread });
  render(<MobileRoot model={model} />);
  const radio = screen.getByTestId('question-option-respond-environment-stage');
  const submit = screen.getByTestId('question-submit-respond');
  expect(submit).toBeDisabled();
  fireEvent.press(radio);
  expect(submit).toBeEnabled();
  fireEvent.press(radio);
  expect(submit).toBeDisabled();
  fireEvent.changeText(screen.getByTestId('question-input-respond-environment'), '  本地预演  ');
  fireEvent.changeText(screen.getByTestId('question-input-respond-note'), '');
  await act(async () => fireEvent.press(submit));
  expect(model.answer).toHaveBeenNthCalledWith(1, thread.ref, 'respond', [
    { id: 'environment', selected: [], custom: '本地预演' },
    { id: 'note', selected: [], custom: '' },
  ]);
  expect(screen.getByText('空文本')).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId('question-abort-cancel')));
  expect(model.answer).toHaveBeenNthCalledWith(2, thread.ref, 'cancel', { abort: true });
  expect(screen.getByText('提问已取消')).toBeOnTheScreen();
  expect(screen.queryByTestId('question-submit-cancel')).toBeNull();
  expect(screen.getByText('已回答')).toBeOnTheScreen();
});

test('the transcript hides internal parts and preserves rich prose, questions and photos in order', async () => {
  const imageId = 'report-photo';
  const imageSource = `muster-mobile-image:${imageId}`;
  const imageUri = 'file:///mock-cache/photo.png';
  const loadImage = jest.fn(async () => imageUri);
  const thread = opened('desk', 'worker', [{
    id: 'internal', role: 'assistant', createdAt: updatedAt - 1, text: '后台执行摘要',
    parts: [
      { kind: 'tool', id: 'background', name: '后台命令', status: 'ok', input: 'git status' },
      { kind: 'thinking', text: '后台推理' },
      { kind: 'notice', tone: 'info', text: '此轮仅返回了思考过程' },
    ],
  }, {
    id: 'rich-report', role: 'assistant', createdAt: updatedAt, text: '压缩的文本预览',
    images: [{ id: imageId, name: '核对截图', source: imageSource, mimeType: 'image/png' }],
    parts: [
      { kind: 'text', text: '| 设备 | 状态 |\n| --- | --- |\n| 工作用机 | **正常** |' },
      { kind: 'tool', id: 'check', name: '连接检查', status: 'ok', output: '已收到设备应答' },
      { kind: 'thinking', text: '连接排查内部推理' },
      { kind: 'question', question: { id: 'verify', text: '选择下一步', items: [
        { id: 'scope', text: '核对哪一台？', options: [{ label: '工作用机', value: 'desk' }] },
      ] } },
      { kind: 'text', text: `\`\`\`mermaid\nflowchart LR\n  A[发出请求] --> B[收到应答]\n\`\`\`\n\n![核对截图](${imageSource})\n\n请核对这张截图。` },
    ],
  }]);
  const model = makeModel({ thread, loadImage });
  render(<MobileRoot model={model} />);
  const photo = await screen.findByTestId(`message-image-${imageId}`);
  await waitFor(() => expect(within(photo).UNSAFE_getByType(Image).props.source).toEqual({ uri: imageUri }));
  expect(loadImage).toHaveBeenCalledWith(thread.ref, 'rich-report', imageId);
  expect(screen.queryByText('压缩的文本预览')).toBeNull();
  expect(screen.queryByText('后台执行摘要')).toBeNull();
  expect(screen.queryByText('此轮仅返回了思考过程')).toBeNull();
  expect(screen.queryByTestId('transcript-thinking')).toBeNull();
  expect(screen.queryByTestId('transcript-tool-check')).toBeNull();
  expect(screen.queryByTestId('transcript-tool-background')).toBeNull();

  const submit = screen.getByTestId('question-submit-verify');
  expect(within(screen.getByTestId('composer-dock')).getByTestId('question-submit-verify')).toBe(submit);
  const ordered = [screen.getByTestId('markdown-table'),
    screen.getByTestId('markdown-mermaid'), photo, screen.getByText('请核对这张截图。')];
  type OrderedNode = (typeof ordered)[number];
  const renderedOrder = screen.UNSAFE_root.findAll((node: OrderedNode) => ordered.includes(node)).map((node: OrderedNode) => ordered.indexOf(node));
  expect(renderedOrder).toEqual([0, 1, 2, 3]);

  expect(screen.queryByText('已收到设备应答')).toBeNull();

  expect(submit).toBeDisabled();
  fireEvent.press(screen.getByTestId('question-option-verify-scope-desk'));
  await act(async () => fireEvent.press(submit));
  expect(model.answer).toHaveBeenCalledWith(thread.ref, 'verify', [{ id: 'scope', selected: ['desk'] }]);
  expect(screen.getByText('已回答')).toBeOnTheScreen();
  expect(screen.queryByTestId('question-submit-verify')).toBeNull();
  const settledOrder = [screen.getByTestId('markdown-table'), screen.getByText('已回答'), screen.getByTestId('markdown-mermaid')];
  expect(screen.UNSAFE_root.findAll((node: OrderedNode) => settledOrder.includes(node))
    .map((node: OrderedNode) => settledOrder.indexOf(node))).toEqual([0, 1, 2]);
});

test('an expired question and approval stay in the transcript with their original content', () => {
  const thread = opened('desk', 'worker', [
    { id: 'q-expired', role: 'assistant', text: '', createdAt: updatedAt,
      question: { id: 'expired-question', text: '选哪个项目？', status: 'timedOut' } },
    { id: 'a-expired', role: 'assistant', text: '', createdAt: updatedAt,
      approval: { id: 'expired-approval', title: '运行检查', detail: 'npm test', state: 'timedOut' } },
  ]);
  render(<MobileRoot model={makeModel({ thread })} />);
  const transcript = within(screen.getByTestId('thread-feed'));
  expect(transcript.getByText('未回答 · 已超时')).toBeOnTheScreen();
  expect(transcript.getByText('选哪个项目？')).toBeOnTheScreen();
  expect(transcript.getByText('未处理 · 已超时')).toBeOnTheScreen();
  expect(transcript.getByText('npm test')).toBeOnTheScreen();
  expect(screen.queryByTestId('composer-pending-requests')).toBeNull();
});

test('raw terminal records stay on the host while the mobile composer remains usable', () => {
  const thread = opened('desk', 'worker', [{ id: 'terminal:shared', role: 'system', createdAt: updatedAt, text: 'echo internal-command' }]);
  render(<MobileRoot model={makeModel({ thread })} />);
  expect(screen.queryByText('echo internal-command')).toBeNull();
  expect(screen.getByText('终端输出在电脑上查看')).toBeOnTheScreen();
  expect(screen.getByTestId('composer-input')).toHaveProp('editable', true);
});

test('a cached conversation remains readable while offline with send and approvals disabled', () => {
  const thread = opened('remote', 'worker', [{ id: 'cached', role: 'assistant', text: '等待连接恢复。', createdAt: updatedAt,
    approval: { id: 'offline-approval', title: '执行回归', detail: 'npm test' } }]);
  const model = makeModel({ thread });
  render(<MobileRoot model={model} />);
  expect(screen.getByText('等待连接恢复。')).toBeOnTheScreen();
  expect(screen.getByTestId('composer-input')).toHaveProp('editable', false);
  expect(screen.getByTestId('send-message')).toBeDisabled();
  expect(screen.getByTestId('approval-allow-offline-approval')).toBeDisabled();
  fireEvent.press(screen.getByTestId('approval-allow-offline-approval'));
  expect(model.approve).not.toHaveBeenCalled();
});

test('offline transcript shows one actionable connection banner when an error is available', () => {
  const thread = opened('remote', 'worker', [{ id: 'cached', role: 'assistant', text: '本机保存的消息', createdAt: updatedAt }]);
  render(<MobileRoot model={makeModel({ thread: { ...thread, error: '电脑未响应。' } })} />);
  expect(screen.getByText('电脑未响应。')).toBeOnTheScreen();
  expect(screen.queryByText('设备离线。恢复连接后可以发送和审批。')).toBeNull();
  expect(screen.getByText('本机保存的消息')).toBeOnTheScreen();
});

test('cached messages stay readable while the host reconnects and the thread refreshes', () => {
  const thread = opened('desk', 'worker', [{ id: 'previous', role: 'assistant', text: '上次加载的消息', createdAt: updatedAt }]);
  render(<MobileRoot model={makeModel({ thread: { ...thread, loading: true }, devices: [{ ...hosts[0], state: 'connecting' }] })} />);
  expect(screen.getByText('正在重新连接电脑。')).toBeOnTheScreen();
  expect(screen.getByText('上次加载的消息')).toBeOnTheScreen();
  expect(screen.queryByText('正在加载对话')).toBeNull();
  expect(screen.getByTestId('send-message')).toBeDisabled();
});

test('device details show only the route and bounded connection timing information', () => {
  const device: MobileDevice = { ...hosts[0]!, diagnostics: {
    stage: '已连接', path: '加密中继', route: '国内节点', attempts: 2, totalMs: 6890, signalMs: 189,
    gatherMs: 201, transportMs: 6500, mapped: true, fallback: true
  } };
  render(<MobileRoot model={makeModel({ devices: [device] })} />);
  fireEvent.press(screen.getByTestId('nav-contacts'));
  fireEvent.press(screen.getByTestId('device-' + device.id));
  const panel = within(screen.getByTestId('connection-diagnostics'));
  expect(panel.getByText(/国内节点 · 加密中继 · 共 6890 ms/)).toBeTruthy();
  expect(panel.getByText(/信令 189 ms/)).toBeTruthy();
  expect(panel.getByText(/尝试 2 次/)).toBeTruthy();
});

test('only question content scrolls, composing collapses it, and a return to this request restores both fields', async () => {
  const question = { id: 'q', text: '请确认目标', items: [
    { id: 'target', text: '目标', options: [{ label: '预发布', value: 'stage' }] },
    { id: 'note', text: '说明', textInput: {} },
  ] };
  const open = (host: string, text = question.text) => opened(host, 'worker', [
    { id: 'request', role: 'assistant', text: '', createdAt: updatedAt, question: { ...question, text } },
  ]);
  const model = makeModel({ thread: open('desk') });
  const { rerender } = render(<MobileRoot model={model} />);
  const submit = 'question-submit-q';
  const option = 'question-option-q-target-stage';
  const note = 'question-input-q-note';
  expect(within(screen.getByTestId('request-body-q')).queryByTestId(submit)).toBeNull();
  expect(screen.getByTestId(submit)).toBeDisabled();
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
  expect(screen.getByText('还有 2 项未填写')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId(option));
  expect(screen.getByText('还有 1 项未填写')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('question-missing-q'));
  expect(announce).toHaveBeenCalledWith('说明');
  fireEvent.changeText(screen.getByTestId(note), 'A3 portrait');
  fireEvent(screen.getByTestId('composer-input'), 'focus');
  expect(screen.getByTestId('request-summary-q')).toBeCollapsed();
  fireEvent.press(screen.getByTestId('request-summary-q'));
  expect(screen.getByTestId(submit)).toBeEnabled();
  rerender(<MobileRoot model={{ ...model, thread: undefined }} />);
  rerender(<MobileRoot model={{ ...model, thread: open('remote') }} />);
  expect(screen.getByTestId(note)).toHaveProp('value', '');
  rerender(<MobileRoot model={{ ...model, thread: open('desk') }} />);
  expect(screen.getByTestId(option)).toBeChecked();
  expect(screen.getByTestId(note)).toHaveProp('value', 'A3 portrait');
  rerender(<MobileRoot model={{ ...model, thread: open('desk', '新问题') }} />);
  expect(screen.getByTestId(note)).toHaveProp('value', '');
  expect(screen.getByTestId(option)).not.toBeChecked();
  fireEvent.changeText(screen.getByTestId(note), '第二份');
  rerender(<MobileRoot model={{ ...model, thread: opened('desk') }} />);
  rerender(<MobileRoot model={{ ...model, thread: open('desk', '新问题') }} />);
  expect(screen.getByTestId(note)).toHaveProp('value', '');
});

test('answer drafts do not survive a changed pairing, a denied thread or elapsed deadline', () => {
  const question = { id: 'q', text: '想用哪版？', deadlineAt: Date.now() + 2000 };
  const thread = opened('desk', 'worker', [{ id: 'request', role: 'assistant', text: '', createdAt: updatedAt, question }]);
  const model = makeModel({ thread });
  const { rerender } = render(<MobileRoot model={model} />);
  const input = () => screen.getByTestId('question-input-q-q');
  fireEvent.changeText(input(), 'A');
  rerender(<MobileRoot model={{ ...model, thread: undefined, devices: [{ ...hosts[0], mediaVersion: 2 }] }} />);
  rerender(<MobileRoot model={model} />);
  expect(input()).toHaveProp('value', '');
  fireEvent.changeText(input(), 'B');
  rerender(<MobileRoot model={{ ...model, thread: { ...thread, draftDenied: true } }} />);
  rerender(<MobileRoot model={model} />);
  expect(input()).toHaveProp('value', '');
  fireEvent.changeText(input(), 'C');
  act(() => jest.advanceTimersByTime(2100));
  expect(screen.getByTestId('question-submit-q')).toBeDisabled();
  rerender(<MobileRoot model={{ ...model, thread: undefined }} />);
  rerender(<MobileRoot model={model} />);
  expect(input()).toHaveProp('value', '');
});

test('more results expand inline without removing previous groups, or changing the selected filter', () => {
  const rows = Array.from({ length: 6 }, (_, index) => ({ ...recent, target: { ...recent.target, id: String(index) } }));
  const model = makeModel({ devices: [{ ...hosts[0], agents: rows }] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.queryByTestId('board-agent-desk-5')).toBeNull();
  fireEvent.press(screen.getByTestId('board-expand-results'));
  act(() => jest.advanceTimersByTime(300));
  expect(screen.getByTestId('board-filter-all')).toBeSelected();
  expect(screen.getByTestId('worker-desk-shared')).toBeOnTheScreen();
  expect(screen.getByTestId('board-agent-desk-5')).toBeOnTheScreen();
  expect(screen.queryByTestId('board-expand-results')).toBeNull();
});

test('a device can fold its workspaces without changing settings or opening a row at the end of a swipe', () => {
  const model = makeModel();
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-contacts'));
  fireEvent.press(screen.getByTestId('toggle-workspaces-desk'));
  expect(screen.queryByTestId('contact-desk-p')).toBeNull();
  expect(screen.getByTestId('contact-remote-p')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('toggle-workspaces-desk'));
  const row = screen.getByTestId('contact-desk-p');
  fireEvent(row, 'touchStart', { nativeEvent: { pageX: 190 } });
  fireEvent.press(row, { nativeEvent: { pageX: 45 } });
  expect(model.openThread).not.toHaveBeenCalled();
  fireEvent.press(row);
  expect(model.openThread).toHaveBeenCalledTimes(1);
});

test('a single choice sends its wire value and shows the readable label in the result', async () => {
  const thread = opened('desk', 'agent', [{ id: 'ask', role: 'assistant', text: '', createdAt: updatedAt,
    question: { id: 'size', text: '尺寸', options: [{ value: 's', label: '手机竖版' }] } }]);
  const model = makeModel({ thread });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('question-option-size-size-s'));
  await act(async () => fireEvent.press(screen.getByTestId('question-submit-size')));
  expect(model.answer).toHaveBeenCalledWith(thread.ref, 'size', 's');
  expect(within(screen.getByTestId('thread-feed')).getByText('手机竖版')).toBeOnTheScreen();
});

test('scrolling back through a long board reveals filters, selecting one resets the scroll position', () => {
  render(<MobileRoot model={makeModel()} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  const list = screen.getByTestId('board-feed');
  const scroll = (y: number) => fireEvent.scroll(list, { nativeEvent: {
    layoutMeasurement: { width: 320, height: 600 }, contentSize: { width: 320, height: 3000 }, contentOffset: { x: 0, y },
  } });
  scroll(1200);
  expect(screen.getAllByTestId('board-filters', { includeHiddenElements: true })).toHaveLength(1);
  scroll(980);
  expect(screen.getAllByTestId('board-filters', { includeHiddenElements: true })).toHaveLength(2);
  fireEvent.press(screen.getByTestId('board-filter-done'));
  expect(screen.getByTestId('board-filter-done')).toBeSelected();
  expect(screen.getAllByTestId('board-filters', { includeHiddenElements: true })).toHaveLength(1);
});

test.each(['ios', 'android'] as const)('%s leaves just the active answer above the keyboard and restores the message draft', platform => {
  jest.replaceProperty(Platform, 'OS', platform);
  const thread = opened('desk', 'agent', [{ id: 'q', role: 'assistant', text: '', createdAt: updatedAt,
    question: { id: 'q', text: '选择尺寸' } }]);
  render(<MobileRoot model={makeModel({ thread, draftText: () => '普通草稿' })} />);
  const field = screen.getByTestId('question-input-q-q');
  fireEvent(field, 'focus');
  act(() => DeviceEventEmitter.emit('keyboardDidShow', {
    duration: 0, easing: 'keyboard', endCoordinates: { screenX: 0, screenY: 410, width: 375, height: 257 },
  }));
  expect(screen.queryByTestId('composer-input')).toBeNull();
  fireEvent.changeText(field, 'A3');
  expect(screen.getByTestId('question-submit-q')).toBeEnabled();
  act(() => DeviceEventEmitter.emit('keyboardDidHide', {
    duration: 0, easing: 'keyboard', endCoordinates: { screenX: 0, screenY: 667, width: 375, height: 0 },
  }));
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '普通草稿');
  expect(field).toHaveProp('value', 'A3');
});

test('search matches split workspace, conversation and device terms, filters drafts and restores the filter after Back', async () => {
  const model = makeModel({ draftStatus: ref => ({ text: ref.kind === 'worker', attachments: ref.hostId === 'remote' }) });
  const view = render(<MobileRoot model={model} />);
  expect(screen.getByLabelText(/个人调度.*附件草稿/)).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('open-search'));
  const search = screen.getByTestId('destination-search');
  fireEvent.changeText(search, '已归档会话');
  expect(screen.getByText('没有匹配的会话')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('清空搜索'));
  expect(screen.getByTestId('destination-desk-agent-p')).toBeOnTheScreen();
  const dismiss = jest.spyOn(Keyboard, 'dismiss');
  fireEvent.press(screen.getByTestId('search-drafts'));
  expect(dismiss).toHaveBeenCalled();
  expect(screen.queryByTestId('destination-desk-agent-p')).toBeNull();
  expect(screen.getByTestId('destination-remote-agent-p')).toBeOnTheScreen();
  fireEvent.changeText(search, '排查   产品 工作电脑');
  expect(screen.queryByTestId('destination-remote-agent-p')).toBeNull();
  fireEvent.press(screen.getByTestId('destination-desk-worker-shared'));
  const thread = opened('desk');
  expect(model.openThread).toHaveBeenCalledWith(thread.ref, { fromBoard: true });
  view.rerender(<MobileRoot model={{ ...model, thread }} />);
  fireEvent.press(screen.getByTestId('detail-back'));
  expect(model.closeThread).toHaveBeenCalledTimes(1);
  view.rerender(<MobileRoot model={model} />);
  expect(screen.getByTestId('destination-search')).toHaveProp('defaultValue', '排查   产品 工作电脑');
  expect(screen.getByTestId('search-drafts')).toBeSelected();
  expect(screen.getByTestId('destination-desk-worker-shared')).toBeOnTheScreen();
});

test.each(['ios', 'android'] as const)('%s only a horizontal drag from the trailing column reveals recent actions and each action addresses the correct device', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const selection = jest.spyOn(Haptics, 'selectionAsync').mockResolvedValue(undefined);
  const android = jest.spyOn(Haptics, 'performAndroidHapticsAsync').mockResolvedValue(undefined);
  const setRecentUnread = jest.fn(async () => {});
  const setRecentPinned = jest.fn(async () => {});
  const model = makeModel({ setRecentUnread, setRecentPinned });
  render(<MobileRoot model={model} />);
  const ref = { hostId: 'desk', ...recent.target };
  const id = 'desk-agent-p';
  const mark = 'swipe-mark-' + id;
  function swipe(inset: number, dx: number, dy: number) {
    const row = screen.getByTestId('swipe-' + id);
    const pageX = Dimensions.get('window').width - inset;
    fireEvent(row, 'touchStart', { nativeEvent: { pageX, pageY: 100, touches: [{}] } });
    fireEvent(row, 'touchMove', { nativeEvent: { pageX: pageX + dx, pageY: 100 + dy, touches: [{}] } });
    fireEvent(row, 'touchEnd');
  }
  swipe(170, -100, 4);
  swipe(50, -60, -120);
  expect(screen.queryByTestId(mark)).toBeNull();
  expect(selection).not.toHaveBeenCalled();
  expect(android).not.toHaveBeenCalled();
  swipe(50, -95, 3);
  if (os === 'ios') expect(selection).toHaveBeenCalledTimes(1);
  else expect(android).toHaveBeenCalledWith(Haptics.AndroidHaptics.Context_Click);
  expect(screen.getByTestId(mark)).toHaveAccessibleName('标为未读');
  const context = screen.getByTestId('swipe-context-' + id);
  expect(within(context).getByText('产品调度')).toBeOnTheScreen();
  expect(within(context).getByText('工作电脑')).toBeOnTheScreen();
  expect(within(screen.getByTestId(mark)).getByText('标为未读')).toHaveProp('maxFontSizeMultiplier', 1.1);
  expect(screen.queryByTestId('recent-desk-p')).toBeNull();
  fireEvent.press(context);
  expect(screen.queryByTestId(mark)).toBeNull();
  expect(screen.getByTestId('recent-desk-p')).toBeOnTheScreen();
  swipe(48, -80, 2);
  swipe(200, 60, 2);
  expect(screen.queryByTestId(mark)).toBeNull();
  swipe(50, -77, 2);
  fireEvent.press(screen.getByTestId(mark));
  expect(setRecentUnread).toHaveBeenCalledWith(ref, true);
  swipe(50, -77, 3);
  fireEvent.press(screen.getByTestId('swipe-pin-' + id));
  expect(setRecentPinned).toHaveBeenCalledWith(ref, true);
  swipe(50, -90, 3);
  await act(async () => fireEvent.press(screen.getByTestId('swipe-remove-' + id)));
  expect(model.removeRecent).toHaveBeenCalledWith(ref);
  expect(model.openThread).not.toHaveBeenCalled();
});

test('compact recent header keeps a single reachable search and settings when the page heading scrolls away', () => {
  render(<MobileRoot model={makeModel()} />);
  const scroll = (y: number) => fireEvent.scroll(screen.getByTestId('recent-feed'), { nativeEvent: {
    contentOffset: { y }, contentSize: { width: 400, height: 1400 }, layoutMeasurement: { width: 400, height: 640 },
  } });
  scroll(165);
  expect(screen.getByTestId('open-settings')).toBeEnabled();
  expect(screen.queryByText('1 台设备在线')).toBeNull();
  scroll(0);
  expect(screen.getByText('1 台设备在线')).toBeOnTheScreen();
  scroll(176);
  fireEvent.press(screen.getByTestId('open-search'));
  expect(screen.getByTestId('destination-search')).toBeOnTheScreen();
});

test('pairing exposes the confirmation step and a success notice only after the desktop accepts', async () => {
  let confirm!: () => void;
  const pair = jest.fn(() => new Promise<void>(done => { confirm = done; }));
  render(<MobileRoot model={makeModel({ devices: [], pair })} />);
  fireEvent.press(screen.getByTestId('add-first-device'));
  fireEvent.changeText(screen.getByTestId('pair-paste-input'), 'muster-mobile://pair/example');
  fireEvent.press(screen.getByTestId('pair-submit'));
  expect(screen.getByText('正在等待电脑确认')).toBeOnTheScreen();
  expect(screen.queryByTestId('pair-submit')).toBeNull();
  expect(screen.queryByText(/配对成功/)).toBeNull();
  await act(async () => confirm());
  expect(screen.getByText(/配对成功/)).toBeOnTheScreen();
  expect(screen.getByTestId('nav-contacts')).toBeSelected();
});

test('reconnect retries this conversation’s own computer and preserves the cached transcript on failure', async () => {
  const retryHost = jest.fn(async () => { throw new Error('请先唤醒电脑'); });
  const thread = opened('remote', 'agent', [{ id: 'cached', role: 'user', text: '上次的计划', createdAt: updatedAt }]);
  const model = makeModel({ thread: { ...thread, error: '请先唤醒电脑' }, retryHost });
  const view = render(<MobileRoot model={model} />);
  await act(async () => fireEvent.press(screen.getByTestId('thread-reconnect')));
  expect(retryHost).toHaveBeenCalledWith('remote');
  expect(screen.getByText('请先唤醒电脑')).toBeOnTheScreen();
  expect(screen.getByText('上次的计划')).toBeOnTheScreen();
  view.rerender(<MobileRoot model={{ ...model, thread, devices: hosts.map(d => ({ ...d, state: 'online' as const })) }} />);
  expect(screen.queryByText('请先唤醒电脑')).toBeNull();
});

test('a prompt idle refresh cannot erase a successful receipt before it is readable', async () => {
  const thread = { ...opened('desk', 'agent'), turnState: 'idle' as const, queuedCount: 0 };
  const model = makeModel({ thread });
  const view = render(<MobileRoot model={model} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '校对交付时间');
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  act(() => jest.advanceTimersByTime(700));
  expect(screen.getByText('电脑已收到')).toBeOnTheScreen();
  view.rerender(<MobileRoot model={{ ...model, thread: { ...thread, turnState: 'processing' } }} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  expect(screen.queryByText('电脑已收到')).toBeNull();
  act(() => jest.advanceTimersByTime(1800));
  view.rerender(<MobileRoot model={model} />);
  expect(screen.queryByText('电脑已收到')).toBeNull();
});

test('unconfirmed delivery requires a conversation check, never auto resends and can retry after a confirmed failure', async () => {
  const send = jest.fn<Promise<void>, [MobileThreadRef, string]>()
    .mockRejectedValueOnce(new UnconfirmedActionError('没有回执'))
    .mockRejectedValueOnce(new Error('电脑忙')).mockResolvedValueOnce(undefined);
  const thread = opened('desk', 'agent');
  const model = makeModel({ thread, send });
  render(<MobileRoot model={model} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '请确认文件');
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(screen.getByTestId('send-message')).toBeDisabled();
  expect(screen.queryByTestId('retry-send')).toBeNull();
  await act(async () => fireEvent.press(screen.getByTestId('verify-send')));
  expect(model.refresh).toHaveBeenCalledWith(thread.ref);
  expect(screen.queryByText('电脑已收到')).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => fireEvent.press(screen.getByTestId('retry-send')));
  expect(screen.getByText('电脑忙')).toBeOnTheScreen();
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '请确认文件');
  await act(async () => fireEvent.press(screen.getByTestId('retry-send')));
  expect(send).toHaveBeenCalledTimes(3);
  expect(send).toHaveBeenLastCalledWith(thread.ref, '请确认文件');
  expect(screen.queryByTestId('retry-send')).toBeNull();
});

test('quick tasks count requests and sort actionable work before desktop-only work, skipping expired items', () => {
  const since = Date.now();
  const mobile: MobileConversation = { ...work, board: { group: 'needsYou', state: 'question', since, deadlineAt: since + 62_000, pending: 2 } };
  const desktop: MobileConversation = { ...recent, board: { group: 'needsYou', state: 'approval', since, desktopOnly: true } };
  const model = makeModel({ devices: [{ ...hosts[0], agents: [desktop], conversations: [mobile] }] });
  render(<MobileRoot model={model} />);
  expect(screen.getByTestId('nav-board')).toHaveAccessibleName('全局看板，3 项等你处理');
  expect(screen.getByText('手机可办 2 项')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('quick-tasks'));
  expect(screen.getByTestId('nav-board')).toBeSelected();
  expect(screen.getByTestId('board-filter-needs_you')).toBeSelected();
  const list = within(screen.getByTestId('board-feed'));
  expect(list.getAllByTestId(/^(worker|board-agent)-desk/).map(item => item.props.testID)).toEqual(['worker-desk-shared', 'board-agent-desk-p']);
  expect(list.getByText('剩余 2 分钟')).toBeOnTheScreen();
  expect(list.getByTestId('worker-desk-shared').props.accessibilityLabel).toContain(new Date(since + 62_000).toLocaleString('zh-CN'));
  act(() => jest.advanceTimersByTime(2200));
  expect(list.getByText('剩余 60 秒')).toBeOnTheScreen();
  act(() => jest.advanceTimersByTime(1200));
  expect(list.getByText('剩余 59 秒')).toBeOnTheScreen();
  act(() => jest.advanceTimersByTime(60_000));
  expect(screen.getByTestId('nav-board')).toHaveAccessibleName('全局看板，1 项等你处理');
  expect(list.queryByTestId('worker-desk-shared')).toBeNull();
});

test('an empty pending filter explains the state and offers a return to the overview', () => {
  const model = makeModel({ devices: [{ ...hosts[0], conversations: [] }] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  fireEvent.press(screen.getByTestId('board-filter-needs_you'));
  expect(screen.getByText('当前没有待办')).toBeOnTheScreen();
  fireEvent.press(screen.getByText('查看工作概览'));
  expect(screen.getByTestId('board-filter-all')).toBeSelected();
});

test.each(['ios', 'android'] as const)('%s next task appears after a successful response and skips failed, desktop-only or just-handled requests', async os => {
  jest.replaceProperty(Platform, 'OS', os);
  const success = jest.spyOn(Haptics, 'notificationAsync').mockResolvedValue(undefined);
  const android = jest.spyOn(Haptics, 'performAndroidHapticsAsync').mockResolvedValue(undefined);
  const since = Date.now();
  const question: MobileConversation = { ...work, board: { group: 'needsYou', state: 'question', since } };
  const approval: MobileConversation = { ...recent, board: { group: 'needsYou', state: 'approval', since } };
  const desktop: MobileConversation = { ...approval, target: { ...recent.target, id: 'other' }, board: { ...approval.board!, desktopOnly: true } };
  const devices = [{ ...hosts[0], agents: [desktop, approval], conversations: [question] }];
  const thread = opened('desk', 'worker', [
    { id: 'msg', role: 'assistant', text: '', createdAt: updatedAt,
      question: { id: 'question', text: '选择颜色', options: [{ label: '蓝色', value: 'blue' }] } },
  ]);
  const answer = jest.fn().mockRejectedValueOnce(new Error('请稍后重试')).mockResolvedValue(undefined);
  const model = makeModel({ devices, thread, answer });
  const view = render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('question-option-question-question-blue'));
  await act(async () => fireEvent.press(screen.getByTestId('question-submit-question')));
  expect(screen.queryByTestId('thread-next-task')).toBeNull();
  expect(success).not.toHaveBeenCalled();
  expect(android).not.toHaveBeenCalledWith(Haptics.AndroidHaptics.Confirm);
  await act(async () => fireEvent.press(screen.getByTestId('question-submit-question')));
  if (os === 'ios') expect(success).toHaveBeenCalledWith(Haptics.NotificationFeedbackType.Success);
  else expect(android).toHaveBeenCalledWith(Haptics.AndroidHaptics.Confirm);
  expect(screen.getByText('产品调度 · 工作电脑')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('thread-next-task'));
  const next = opened('desk', 'agent', [{ id: 'msg2', role: 'assistant', text: '', createdAt: updatedAt,
    approval: { id: 'permission', title: '运行测试', detail: 'npm test', canApprove: true, canDeny: true } }]);
  expect(model.openThread).toHaveBeenCalledWith(next.ref, { fromBoard: true });
  view.rerender(<MobileRoot model={{ ...model, thread: next }} />);
  expect(screen.getByText('允许后，电脑将执行本次请求。')).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId('approval-allow-permission')));
  expect(model.approve).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('thread-next-task')).toBeNull();
});

test('a share targets a workspace only and remains available after a failed import without sending', async () => {
  const share = { id: 'once', text: '文案', files: [] };
  const handoff = { share, consumeShare: jest.fn(), consumeAlert: jest.fn() };
  const acceptShare = jest.fn().mockRejectedValueOnce(new Error('附件已满')).mockResolvedValueOnce(undefined);
  const model = makeModel({ acceptShare });
  render(<MobileRoot model={model} handoff={handoff} />);
  expect(screen.getByText('文案')).toBeOnTheScreen();
  expect(screen.queryByTestId('destination-desk-worker-shared')).toBeNull();
  await act(async () => fireEvent.press(screen.getByTestId('destination-desk-agent-p')));
  expect(screen.getByText('附件已满')).toBeOnTheScreen();
  expect(handoff.consumeShare).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByTestId('destination-remote-agent-p')));
  expect(acceptShare).toHaveBeenLastCalledWith({ hostId: 'remote', ...recent.target }, share);
  expect(handoff.consumeShare).toHaveBeenCalledTimes(1);
  expect(model.send).not.toHaveBeenCalled();
});

test('sharing without a workspace offers refresh or pairing and retains the import while pairing', async () => {
  const handoff = { share: { id: 'text', text: '明天的安排', files: [] }, consumeShare: jest.fn(), consumeAlert: jest.fn() };
  const empty = makeModel({ devices: [{ ...hosts[0], agents: [] }] });
  const view = render(<MobileRoot model={empty} handoff={handoff} />);
  expect(screen.getByText('没有可用的工作区')).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByRole('button', { name: '重试' })));
  expect(empty.refresh).toHaveBeenCalledTimes(1);
  const revoked = makeModel({ devices: [{ ...hosts[0], state: 'revoked' }] });
  view.rerender(<MobileRoot model={revoked} handoff={handoff} />);
  expect(screen.queryByTestId('destination-desk-agent-p')).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: '添加设备' }));
  expect(screen.getByTestId('pair-paste-input')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('detail-back'));
  expect(screen.getByText('明天的安排')).toBeOnTheScreen();
  expect(handoff.consumeShare).not.toHaveBeenCalled();
});

test('cold notification waits for a snapshot, routes once and rejects expired or replaced pairings', () => {
  const token = notificationToken('original', recent.target);
  const handoff = { alert: { token, expired: false }, consumeShare: jest.fn(), consumeAlert: jest.fn() };
  const host = { ...hosts[0], notificationKey: 'original' };
  const model = makeModel({ devices: [{ ...host, agents: [] }] });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = render(<MobileRoot model={model} handoff={handoff} />);
  expect(handoff.consumeAlert).not.toHaveBeenCalled();
  const loaded = { ...model, devices: [host] };
  view.rerender(<MobileRoot model={loaded} handoff={handoff} />);
  expect(model.openThread).toHaveBeenCalledWith({ hostId: 'desk', ...recent.target }, { fromBoard: true });
  view.rerender(<MobileRoot model={loaded} handoff={handoff} />);
  expect(handoff.consumeAlert).toHaveBeenCalledTimes(1);
  view.rerender(<MobileRoot model={{ ...model, devices: [{ ...host, notificationKey: 'replacement' }] }}
    handoff={{ ...handoff, alert: { token, expired: true } }} />);
  expect(alert).toHaveBeenCalledWith('无法打开会话', expect.stringContaining('重新配对'));
  expect(model.openThread).toHaveBeenCalledTimes(1);
});
