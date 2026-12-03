/// <reference types="jest" />

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Animated, DeviceEventEmitter, Image, KeyboardAvoidingView, Platform } from 'react-native';
import { MOBILE_WORKSPACE_AVATAR_PREFIX, type MobileConversation, type MobileMessage } from '@muster/mobile-protocol';
import type { MobileDevice, MobileModel, MobileOpenThread, MobileThreadRef } from '../../model';
import { mobileWorkspaceIconSource } from '../../workspaceIcons';
import { MobileRoot } from '../MobileRoot';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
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

// Native frames belong to MobileMotion.test. Settle them synchronously here so
// the functional screen tests do not depend on the host runner's frame clock.
beforeEach(() => {
  jest.spyOn(Animated, 'timing').mockImplementation((_value, _config) => ({
    start: (complete) => complete?.({ finished: true }), stop: () => {}, reset: () => {},
  }));
});

afterEach(() => jest.restoreAllMocks());

const updatedAt = Date.UTC(2026, 11, 2, 7);
const work: MobileConversation = { target: { kind: 'worker', id: 'shared' }, title: '排查连接', workspaceId: 'p', workspaceName: '产品', phase: 'needs_you', updatedAt };
const recent: MobileConversation = { target: { kind: 'agent', id: 'p' }, title: '产品调度', workspaceId: 'p', workspaceName: '产品', phase: 'idle', updatedAt, preview: '发布准备好了。' };
const hosts: MobileDevice[] = [
  { id: 'desk', name: '工作电脑', platform: 'darwin', state: 'online', agents: [recent, { ...recent, target: { kind: 'agent', id: 'new' }, title: '从未对话', updatedAt: 0, preview: undefined }], conversations: [work] },
  { id: 'remote', name: '家里电脑', platform: 'win32', state: 'offline', agents: [{ ...recent, title: '个人调度', preview: '草稿可以继续。' }], conversations: [{ ...work, title: '已归档会话', archived: true, phase: 'done' }] },
];

function makeModel(overrides: Partial<MobileModel> = {}) {
  return {
    ready: true, refreshing: false, devices: hosts,
    refresh: jest.fn(async () => {}), pair: jest.fn(async () => {}), removeHost: jest.fn(async () => {}),
    retryHost: jest.fn(async () => {}), openThread: jest.fn(async () => {}), closeThread: jest.fn(),
    loadOlder: jest.fn(async () => {}), send: jest.fn(async () => {}), approve: jest.fn(async () => {}), answer: jest.fn(async () => {}),
    ...overrides,
  } satisfies MobileModel;
}

function opened(hostId: string, kind: 'agent' | 'worker' = 'worker', messages: MobileMessage[] = []): MobileOpenThread {
  const conversation = kind === 'agent' ? recent : work;
  const ref: MobileThreadRef = { ...conversation.target, hostId };
  return { ref, hostName: hostId === 'desk' ? '工作电脑' : '家里电脑', loading: false,
    data: { ...conversation, type: 'thread', messages, canSend: true } };
}

test('recent conversations are schedulers, contacts are grouped by device, and board filters all conversations', () => {
  const model = makeModel();
  render(<MobileRoot model={model} />);
  expect(screen.getByTestId('nav-recent')).toBeSelected();
  expect(screen.getByTestId('recent-desk-p')).toBeOnTheScreen();
  expect(screen.queryByText('从未对话')).toBeNull();
  expect(screen.queryByText('排查连接')).toBeNull();

  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByText('从未对话')).toBeOnTheScreen();
  expect(screen.getByText('离线')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('contact-remote-p'));
  expect(model.openThread).toHaveBeenCalledWith({ hostId: 'remote', kind: 'agent', id: 'p' });

  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.getByText('排查连接')).toBeOnTheScreen();
  expect(screen.getByTestId('board-agent-desk-p')).toBeOnTheScreen();
  expect(screen.getByTestId('board-agent-remote-p')).toBeOnTheScreen();
  expect(screen.queryByText('从未对话')).toBeNull();
  fireEvent.press(screen.getByTestId('board-agent-remote-p'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'remote', kind: 'agent', id: 'p' });
  expect(screen.getByText('已归档会话')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('board-filter-archived'));
  expect(screen.queryByText('排查连接')).toBeNull();
  fireEvent.press(screen.getByTestId('worker-remote-shared'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'remote', kind: 'worker', id: 'shared' });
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
  expect(screen.getByRole('header', { name: '联系人' })).toBeOnTheScreen();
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

test('board separates scheduler and worker IDs on the same device', () => {
  const model = makeModel({ devices: [{
    ...hosts[0],
    agents: [{ ...recent, target: { kind: 'agent', id: work.target.id }, title: '同 ID 调度' }]
  }] });
  render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-board'));
  fireEvent.press(screen.getByTestId('worker-desk-shared'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'desk', kind: 'worker', id: 'shared' });
  fireEvent.press(screen.getByTestId('board-agent-desk-shared'));
  expect(model.openThread).toHaveBeenLastCalledWith({ hostId: 'desk', kind: 'agent', id: 'shared' });
});

test('identical host names remain distinguishable in contacts, on the board, and while replying', () => {
  const devices = hosts.map(host => ({ ...host, name: 'Muster-PC' }));
  const model = makeModel({ devices });
  const view = render(<MobileRoot model={model} />);
  fireEvent.press(screen.getByTestId('nav-contacts'));
  expect(screen.getByLabelText('设备设置，Muster-PC · DESK，在线')).toBeOnTheScreen();
  expect(screen.getByLabelText('设备设置，Muster-PC · REMOTE，离线')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('nav-board'));
  expect(screen.getByLabelText('排查连接，需要你，Muster-PC · DESK')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('nav-recent'));
  view.rerender(<MobileRoot model={makeModel({ devices, thread: opened('desk') })} />);
  expect(screen.getByText('Muster-PC · DESK · 产品')).toBeOnTheScreen();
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

test('drafts are scoped to the host and failed sends preserve the pending text for retry', async () => {
  const send = jest.fn<Promise<void>, [MobileThreadRef, string]>().mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce(undefined);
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
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(send).toHaveBeenLastCalledWith(first.ref, '第一台的草稿');
  expect(screen.getByTestId('composer-input')).toHaveProp('value', '');
});

test('approvals identify the execution host and structured questions send selected values', async () => {
  const thread = opened('desk', 'worker', [
    { id: 'msg-approval', role: 'assistant', text: '在电脑运行检查。', createdAt: updatedAt,
      approval: { id: 'a', title: '运行测试', detail: 'npm test', canApprove: true, canDeny: true } },
    { id: 'msg-question', role: 'assistant', text: '', createdAt: updatedAt,
      question: { id: 'q', text: '请确认目标', items: [
        { id: 'target', text: '目标', options: [{ label: '预发布', value: 'stage' }] },
        { id: 'note', text: '说明', textInput: {} },
      ] } },
  ]);
  const model = makeModel({ thread });
  render(<MobileRoot model={model} />);
  expect(screen.getByText('执行设备 · 工作电脑')).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId('approval-allow-a')));
  expect(model.approve).toHaveBeenCalledWith(thread.ref, 'a', true);
  expect(screen.queryByTestId('approval-allow-a')).toBeNull();
  fireEvent.press(screen.getByTestId('question-option-q-target-stage'));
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

test('a rich message keeps its table, tool, question, diagram and loaded photo in transcript order', async () => {
  const imageId = 'report-photo';
  const imageSource = `muster-mobile-image:${imageId}`;
  const imageUri = 'file:///mock-cache/photo.png';
  const loadImage = jest.fn(async () => imageUri);
  const thread = opened('desk', 'worker', [{
    id: 'rich-report', role: 'assistant', createdAt: updatedAt, text: '压缩的文本预览',
    images: [{ id: imageId, name: '核对截图', source: imageSource, mimeType: 'image/png' }],
    parts: [
      { kind: 'text', text: '| 设备 | 状态 |\n| --- | --- |\n| 工作用机 | **正常** |' },
      { kind: 'tool', id: 'check', name: '连接检查', status: 'ok', output: '已收到设备应答' },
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

  const tool = screen.getByTestId('transcript-tool-check');
  const submit = screen.getByTestId('question-submit-verify');
  const ordered = [screen.getByTestId('markdown-table'), tool, submit,
    screen.getByTestId('markdown-mermaid'), photo, screen.getByText('请核对这张截图。')];
  type OrderedNode = (typeof ordered)[number];
  const renderedOrder = screen.UNSAFE_root.findAll((node: OrderedNode) => ordered.includes(node)).map((node: OrderedNode) => ordered.indexOf(node));
  expect(renderedOrder).toEqual([0, 1, 2, 3, 4, 5]);

  expect(screen.queryByText('已收到设备应答')).toBeNull();
  fireEvent.press(tool);
  expect(tool).toHaveProp('accessibilityState', expect.objectContaining({ expanded: true }));
  expect(screen.getByText('已收到设备应答')).toBeOnTheScreen();

  expect(submit).toBeDisabled();
  fireEvent.press(screen.getByTestId('question-option-verify-scope-desk'));
  await act(async () => fireEvent.press(submit));
  expect(model.answer).toHaveBeenCalledWith(thread.ref, 'verify', [{ id: 'scope', selected: ['desk'] }]);
  expect(screen.getByText('已回答')).toBeOnTheScreen();
  expect(screen.queryByTestId('question-submit-verify')).toBeNull();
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
