/// <reference types="jest" />

import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { useState, type ReactNode, type RefObject } from 'react';
import { Platform } from 'react-native';
import type { MobileMessage, MobileThread } from '@muster/mobile-protocol';
import { pickAttachments } from '../../attachments';
import type { MobileDevice, MobileDraftAttachment, MobileModel, MobileOpenThread, MobileThreadRef } from '../../model';
import { ThreadScreen } from '../Thread';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../motion', () => ({
  ...jest.requireActual('../motion'),
  MotionPanel: ({ open, children }: { open: boolean; children: ReactNode }) => open ? children : null,
}));
jest.mock('../../attachments', () => ({ ...jest.requireActual('../../attachments'), pickAttachments: jest.fn() }));

const target = { hostId: 'workstation-b', kind: 'agent', id: 'workspace' } as const;
const device: MobileDevice = { id: target.hostId, name: 'Workstation B', platform: 'darwin', state: 'online', agents: [], conversations: [] };
const photo: MobileDraftAttachment = { id: '01'.repeat(16), uri: 'file:///photo.png', name: 'photo.png', mimeType: 'image/png', size: 12 };
const report: MobileDraftAttachment = { id: '02'.repeat(16), uri: 'file:///report.pdf', name: 'report.pdf', mimeType: 'application/pdf', size: 900 };
const options = [
  { id: 'default', label: '跟随桌面', acceptsImages: true },
  { id: 'text', label: 'Text One', provider: '本机', acceptsImages: false },
  { id: 'vision', label: 'Vision One', provider: '本机', acceptsImages: true },
];

function Fixture({ send = async () => {}, setModel = async () => {}, saveAttachments = async () => {}, startAttachments = [],
  messages = [], dismissOverlay, state = 'online', allowed = true, activity }: {
  send?: MobileModel['send']; setModel?: NonNullable<MobileModel['setModel']>; startAttachments?: MobileDraftAttachment[]; messages?: MobileMessage[];
  saveAttachments?: NonNullable<MobileModel['rememberDraftAttachments']>;
  dismissOverlay?: RefObject<(() => boolean) | undefined>;
  state?: MobileDevice['state'];
  allowed?: boolean;
  activity?: Pick<MobileOpenThread, 'turnState' | 'queuedCount' | 'delivery'>;
}) {
  const [modelId, writeModel] = useState('default');
  const [attachments, writeAttachments] = useState<readonly MobileDraftAttachment[]>(startAttachments);
  const { colors } = useMobileTheme();
  const currentDevice = { ...device, state };
  const data: MobileThread = { type: 'thread', target: { kind: target.kind, id: target.id }, phase: 'idle', updatedAt: 0,
    messages, title: '调度 Agent', workspaceId: 'workspace', workspaceName: '产品', canSend: allowed,
    composer: { models: options, modelId, attachments: { maxFiles: 2, maxFileBytes: 1024, maxTotalBytes: 1800 } } };
  const model: MobileModel = {
    ready: true, refreshing: false, devices: [currentDevice], recent: [], refresh: async () => {}, pair: async () => {},
    removeHost: async () => {}, removeRecent: async () => {}, retryHost: async () => {}, openThread: async () => {}, closeThread: () => {},
    loadOlder: async () => {}, approve: async () => {}, answer: async () => {}, draftAttachments: () => attachments,
    draftText: () => undefined, rememberDraftText: () => {},
    rememberDraftAttachments: async (ref, draft) => { await saveAttachments(ref, draft); writeAttachments(draft); },
    setModel: async (ref, id) => { await setModel(ref, id); writeModel(id); },
    send: async (ref, text, draft) => { await send(ref, text, draft); writeAttachments([]); },
  };
  return <ThreadScreen model={model} thread={{ ref: target, hostName: device.name, data, loading: false, ...activity }} device={currentDevice}
    initialDraft="" rememberDraft={() => {}} colors={colors} close={() => {}} dismissOverlay={dismissOverlay} />;
}

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  jest.mocked(pickAttachments).mockReset();
});
afterEach(() => { jest.useRealTimers(); });

function openAttachments() {
  fireEvent.press(screen.getByLabelText('添加附件'));
}

test('attachment entry, draft and send share one input frame and the tray closes on focus or Back', () => {
  const dismissOverlay: RefObject<(() => boolean) | undefined> = { current: undefined };
  render(<Fixture dismissOverlay={dismissOverlay} />);
  const composer = within(screen.getByTestId('composer-shell'));
  const input = composer.getByTestId('composer-input');
  expect(composer.getByTestId('composer-model')).toBeOnTheScreen();
  expect(composer.getByLabelText('添加附件')).toBeOnTheScreen();
  expect(composer.getByTestId('send-message')).toBeOnTheScreen();
  expect(screen.queryByLabelText('相册')).toBeNull();
  fireEvent.changeText(input, '保留草稿');

  openAttachments();
  expect(screen.getByLabelText('关闭附件')).toBeExpanded();
  expect(screen.getByLabelText('相机')).toBeOnTheScreen();
  expect(screen.getByLabelText('相册')).toBeOnTheScreen();
  expect(screen.getByLabelText('文件')).toBeOnTheScreen();
  fireEvent(input, 'focus');
  expect(screen.queryByLabelText('相册')).toBeNull();

  openAttachments();
  act(() => { expect(dismissOverlay.current?.()).toBe(true); });
  expect(screen.queryByLabelText('相册')).toBeNull();
  expect(input).toHaveDisplayValue('保留草稿');
});

test('the Android capsule uses only the shell border and keeps its native text input editable', () => {
  const android = jest.replaceProperty(Platform, 'OS', 'android');
  try {
    render(<Fixture />);
    const input = screen.getByTestId('composer-input');
    expect(input).toHaveProp('underlineColorAndroid', 'transparent');
    expect(input).toHaveProp('editable', true);
    fireEvent.changeText(input, '发送前可编辑');
    expect(input).toHaveDisplayValue('发送前可编辑');
  } finally {
    android.restore();
  }
});

test('the chooser changes the selected model on this host and retains text when a switch fails', async () => {
  const setModel = jest.fn<Promise<void>, [MobileThreadRef, string]>()
    .mockRejectedValueOnce(new Error('设备拒绝切换')).mockResolvedValueOnce(undefined);
  render(<Fixture setModel={setModel} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '保留这段内容');
  fireEvent.press(screen.getByTestId('composer-model'));
  expect(screen.getByTestId('composer-model-default')).toBeChecked();
  await act(async () => fireEvent.press(screen.getByTestId('composer-model-vision')));
  expect(setModel).toHaveBeenCalledWith(target, 'vision');
  expect(screen.getByText('设备拒绝切换')).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId('composer-model-vision')));
  expect(screen.queryByText('选择模型')).toBeNull();
  expect(screen.getByLabelText('切换模型，Vision One')).toBeOnTheScreen();
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('保留这段内容');
});

test('a busy scheduler still accepts input, shows its queue receipt and clears the count on dequeue', async () => {
  const send = jest.fn(async () => {});
  const view = render(<Fixture activity={{ turnState: 'processing', queuedCount: 0 }} send={send} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  fireEvent.changeText(screen.getByTestId('composer-input'), '请继续检查');
  expect(screen.getByTestId('send-message')).toBeEnabled();
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(send).toHaveBeenCalledWith(target, '请继续检查', undefined);
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('');

  view.rerender(<Fixture activity={{ turnState: 'processing', delivery: 'queued' }} />);
  expect(screen.getByText('处理中… · 电脑已收到，排队中')).toBeOnTheScreen();
  view.rerender(<Fixture activity={{ turnState: 'processing', queuedCount: 1 }} />);
  expect(screen.getByText('处理中… · 1 条消息排队中')).toBeOnTheScreen();
  view.rerender(<Fixture activity={{ turnState: 'processing', queuedCount: 0 }} />);
  expect(screen.getByText('处理中…')).toBeOnTheScreen();
  expect(screen.queryByText(/排队中/)).toBeNull();
  view.rerender(<Fixture activity={{ turnState: 'idle', queuedCount: 0 }} messages={[
    { id: 'after-queue', role: 'assistant', text: '处理完毕。', createdAt: 1 },
  ]} />);
  expect(screen.getByText('处理完毕。')).toBeOnTheScreen();
  expect(screen.queryByText('处理中…')).toBeNull();
});

test.each([
  ['支持宿主排队', { turnState: 'processing', queuedCount: 8 } as const, '排队消息已达上限（8 条），请等 Agent 完成后再发'],
  ['旧桌面', undefined, 'Agent 正忙，请稍后再执行'],
])('%s拒绝发送时显示宿主错误并保留草稿', async (_host, activity, reason) => {
  const send = jest.fn(async () => { throw new Error(reason); });
  render(<Fixture activity={activity} send={send} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '重试时还要这段话');
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(screen.getByText(reason)).toBeOnTheScreen();
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('重试时还要这段话');
  expect(screen.queryByText(/电脑已收到/)).toBeNull();
});

test('native picker results stay as drafts until a file-only send is confirmed', async () => {
  const send = jest.fn<ReturnType<MobileModel['send']>, Parameters<MobileModel['send']>>()
    .mockRejectedValueOnce(new Error('连接中断')).mockResolvedValueOnce(undefined);
  jest.mocked(pickAttachments).mockResolvedValueOnce([photo]).mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ ...report, size: 2000 }]).mockResolvedValueOnce([report]);
  render(<Fixture send={send} />);

  openAttachments();
  await act(async () => fireEvent.press(screen.getByTestId('composer-add-camera')));
  expect(pickAttachments).toHaveBeenCalledWith('camera', 2);
  expect(within(screen.getByTestId('composer-shell')).getByText(photo.name)).toBeOnTheScreen();
  expect(screen.queryByLabelText('相册')).toBeNull();
  openAttachments();
  await act(async () => fireEvent.press(screen.getByTestId('composer-add-photo')));
  expect(pickAttachments).toHaveBeenLastCalledWith('photos', 1);
  openAttachments();
  await act(async () => fireEvent.press(screen.getByTestId('composer-add-file')));
  expect(pickAttachments).toHaveBeenLastCalledWith('files', 1);
  expect(screen.getByText(photo.name)).toBeOnTheScreen();
  expect(screen.getByText('「report.pdf」超过单个文件的 1 KB 限制。')).toBeOnTheScreen();
  openAttachments();
  await act(async () => fireEvent.press(screen.getByTestId('composer-add-file')));
  await act(async () => fireEvent.press(screen.getByTestId(`composer-remove-${photo.id}`)));
  expect(screen.queryByText(photo.name)).toBeNull();

  expect(screen.getByTestId('send-message')).toBeEnabled();
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(send).toHaveBeenCalledWith(target, '', [report]);
  expect(screen.getByText('连接中断')).toBeOnTheScreen();
  expect(screen.getByText(report.name)).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId('send-message')));
  expect(screen.queryByText(report.name)).toBeNull();
});

test('a failed native draft write keeps the previous file and allows retry', async () => {
  const save = jest.fn().mockRejectedValueOnce(new Error('附件草稿未能保存，请腾出手机空间后重试。'))
    .mockRejectedValueOnce(new Error('附件草稿未能移除，请重试。'))
    .mockResolvedValueOnce(undefined);
  jest.mocked(pickAttachments).mockResolvedValue([report]);
  render(<Fixture startAttachments={[photo]} saveAttachments={save} />);
  openAttachments();
  await act(async () => fireEvent.press(screen.getByTestId('composer-add-file')));
  expect(screen.getByText('附件草稿未能保存，请腾出手机空间后重试。')).toBeOnTheScreen();
  expect(screen.queryByText(report.name)).toBeNull();
  expect(screen.getByText(photo.name)).toBeOnTheScreen();

  await act(async () => fireEvent.press(screen.getByTestId(`composer-remove-${photo.id}`)));
  expect(screen.getByText('附件草稿未能移除，请重试。')).toBeOnTheScreen();
  expect(screen.getByText(photo.name)).toBeOnTheScreen();
  await act(async () => fireEvent.press(screen.getByTestId(`composer-remove-${photo.id}`)));
  expect(screen.queryByText(photo.name)).toBeNull();
});

test('switching to a text model leaves the selected image available to remove or send with a compatible model', async () => {
  render(<Fixture startAttachments={[photo, report]} messages={[{ id: 'old-message', role: 'user', text: '', createdAt: 0, attachments: ['older.txt'] }]} />);
  expect(screen.getByText('older.txt')).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('composer-model'));
  await act(async () => fireEvent.press(screen.getByTestId('composer-model-text')));
  expect(screen.getByText('当前模型不支持图片。请移除图片或切换模型。')).toBeOnTheScreen();
  expect(screen.getByText(photo.name)).toBeOnTheScreen();
  expect(screen.getByTestId('send-message')).toBeDisabled();
  await act(async () => fireEvent.press(screen.getByTestId(`composer-remove-${photo.id}`)));
  openAttachments();
  expect(screen.getByTestId('composer-add-camera')).toBeDisabled();
  expect(screen.getByTestId('composer-add-photo')).toBeDisabled();
  expect(screen.getByTestId('composer-add-file')).toBeEnabled();
  expect(screen.getByTestId('send-message')).toBeEnabled();
});

test('a text press admitted online reaches the controller if handover begins before release', async () => {
  const send = jest.fn(async () => {});
  const view = render(<Fixture send={send} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '换网前开始发送');
  const button = screen.getByTestId('send-message');
  const event = {
    currentTarget: { measure: jest.fn() },
    nativeEvent: { pageX: 10, pageY: 10 },
    persist: jest.fn(),
  };
  expect(button.props.onStartShouldSetResponder()).toBe(true);
  act(() => { button.props.onResponderGrant(event); });

  view.rerender(<Fixture send={send} state="offline" />);
  const interrupted = screen.getByTestId('send-message');
  expect(interrupted).toBeDisabled();
  expect(interrupted.props.onStartShouldSetResponder()).toBe(false);
  // Release the native gesture that obtained the responder while enabled.
  await act(async () => { interrupted.props.onResponderRelease(event); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(target, '换网前开始发送', undefined);
});

test('an authorized text draft is sendable during reconnect and remains busy until confirmation', async () => {
  let finish!: () => void;
  const send = jest.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const view = render(<Fixture send={send} />);
  fireEvent.changeText(screen.getByTestId('composer-input'), '恢复后发送');
  view.rerender(<Fixture send={send} state="revoked" />);
  expect(screen.getByTestId('send-message')).toBeDisabled();
  view.rerender(<Fixture send={send} state="connecting" allowed={false} />);
  expect(screen.getByTestId('send-message')).toBeDisabled();
  view.rerender(<Fixture send={send} state="connecting" />);
  expect(screen.getByTestId('composer-model')).toBeDisabled();
  expect(screen.getByTestId('composer-add-attachment')).toBeDisabled();

  const button = screen.getByTestId('send-message');
  expect(button).toBeEnabled();
  expect(button).toHaveProp('accessibilityHint', '连接恢复后发送');
  await act(async () => { fireEvent.press(button); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(target, '恢复后发送', undefined);
  expect(screen.getByTestId('send-message')).toHaveProp('accessibilityState', { busy: true, disabled: true });
  await act(async () => { finish(); });
  expect(screen.getByTestId('composer-input')).toHaveDisplayValue('');
});

test('a reconnecting composer cannot start a send with attachments', () => {
  render(<Fixture state="connecting" startAttachments={[report]} />);
  expect(screen.getByTestId('send-message')).toBeDisabled();
});
