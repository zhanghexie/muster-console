import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { WorkbenchApi } from '../../src/preload/index';
import { t } from '../../src/shared/i18n';
import { parseClientFrame } from '../../src/shared/wsProtocol';
import { handle, invokeIpcChannel } from '../../src/main/ipc/handle';
import { isWebIpcAllowed } from '../../src/main/ipc/accessPolicy';
import { registerTurnChangesIpc } from '../../src/main/turnChanges/ipc';
import { registerExtensionsExtensionIpc } from '../../src/main/ipc/extensions';
import '../../src/preload/index';

const bridge = vi.hoisted(() => ({ expose: vi.fn(), diff: vi.fn() }));
vi.mock('electron', () => ({
  app: { isPackaged: true }, ipcMain: { handle: vi.fn() },
  contextBridge: { exposeInMainWorld: bridge.expose },
  ipcRenderer: { invoke: async (channel: string, ...args: unknown[]) => ({ channel, args }) }
}));
vi.mock('../../src/main/turnChanges/runtime', () => ({
  turnChanges: () => ({ setCollisionHandler() {}, diff: bridge.diff })
}));
vi.mock('../../src/main/agentSession/host/base', () => ({}));
vi.mock('../../src/main/workspaceExecutionContext', () => ({}));
vi.mock('../../src/main/extensions/extensionPublishingClient', () => ({
  configuredPublishingOrigin: () => undefined, ExtensionPublishingClient: class {}
}));
vi.mock('../../src/main/extensions/extensionPublishingLocalService', () => ({ ExtensionPublishingLocalService: class {} }));

type Frame = { channel: string; args: unknown[] };
const desktop: WorkbenchApi = bridge.expose.mock.calls.find(([key]) => key === 'api')![1];
let web: WorkbenchApi;

// Echo the actual serialized request. Tests below replay it through the host
// registry, so a broken namespace alias cannot hide behind a direct packer call.
class LoopbackSocket {
  static OPEN = 1;
  readyState = 1;
  onmessage?: (event: { data: string }) => void;
  send(data: string) {
    const frame = parseClientFrame(JSON.parse(data));
    if (frame?.kind !== 'invoke') throw new Error('Expected an invoke request');
    const { id, channel, args } = frame;
    this.onmessage?.({ data: JSON.stringify({ t: 'result', id, ok: true, result: { channel, args } }) });
  }
}

const target = { kind: 'gui', id: 'session', messageId: 'message' } as const;
const message = { id: target.messageId, role: 'assistant', turnChanges: { state: 'ready', id: 'snapshot' } };
const install = vi.fn((packageKey: string) => ({ ok: true, packageKey }));
const uninstall = vi.fn((packageKey: string) => ({ ok: true, packageKey }));
const originalUrl = location.href;
const originalApi = Object.getOwnPropertyDescriptor(window, 'api');
beforeAll(async () => {
  const ctx = { agentSessions: {
    entries: new Map([[target.id, { messages: [message] }]]), getWorkspaceContext: () => undefined
  } } as unknown as Parameters<typeof registerTurnChangesIpc>[0];
  registerTurnChangesIpc(ctx);
  registerExtensionsExtensionIpc(ctx, {
    catalog: {}, installCenterRelease: install, uninstallCenterRelease: uninstall,
    listCenterCatalog: ({ force }: { force: boolean }) => ({ force })
  } as unknown as Parameters<typeof registerExtensionsExtensionIpc>[1]);
  vi.stubGlobal('WebSocket', LoopbackSocket);
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  history.replaceState(null, '', '/?token=fixture');
  Reflect.deleteProperty(window, 'api');
  const { installWebApiShimIfBrowser } = await import('../../src/renderer/src/webApiShim');
  installWebApiShimIfBrowser();
  web = window.api;
});
afterAll(() => {
  Reflect.deleteProperty(window, 'api');
  if (originalApi) Object.defineProperty(window, 'api', originalApi);
  vi.unstubAllGlobals();
  history.replaceState(null, '', originalUrl);
});
beforeEach(() => { bridge.diff.mockReset(); });

async function frames(send: (api: WorkbenchApi) => Promise<unknown>) {
  const local = await send(desktop) as Frame;
  const remote = await send(web) as Frame;
  expect(remote).toEqual(JSON.parse(JSON.stringify(local)));
  return [local, remote];
}
function replay({ channel, args }: Frame, index: number) {
  const kind = index === 0 ? 'desktop' : 'web';
  return invokeIpcChannel(channel, args, { id: kind, kind, isAlive: () => true });
}

it('reads the host-owned snapshot for exactly the selected file on both transports', async () => {
  bridge.diff.mockReturnValue('fixture diff');
  const requests = await frames(api => api.turnChanges.diff(target, '子目录/a b.ts'));
  expect(requests[0]).toEqual({ channel: 'turnChanges:diff', args: [{ target, file: '子目录/a b.ts' }] });
  for (const [index, frame] of requests.entries()) {
    await expect(replay(frame, index)).resolves.toEqual({ ok: true, diff: 'fixture diff' });
  }
  expect(bridge.diff).toHaveBeenCalledTimes(2);
  for (const args of bridge.diff.mock.calls) expect(args).toEqual(['snapshot', 'gui:session', 'message', '子目录/a b.ts']);
});

it('rejects a removed message and propagates an expired snapshot without a fallback read', async () => {
  bridge.diff.mockImplementation(() => { throw new Error('snapshot expired'); });
  const stale = await frames(api => api.turnChanges.diff({ ...target, messageId: 'removed' }, 'a.ts'));
  for (const [index, frame] of stale.entries()) {
    await expect(replay(frame, index)).resolves.toEqual({ ok: false, error: t('本轮改动快照不可用') });
  }
  expect(bridge.diff).not.toHaveBeenCalled();
  const expired = await frames(api => api.turnChanges.diff(target, 'a.ts'));
  for (const [index, frame] of expired.entries()) {
    await expect(replay(frame, index)).resolves.toEqual({ ok: false, error: 'snapshot expired' });
  }
  expect(bridge.diff).toHaveBeenCalledTimes(2);
});

it('does not read or revert a legacy dispatch snapshot even with matching IDs', async () => {
  const owner = { kind: 'dispatch', id: target.id } as const;
  const legacy = { ...owner, messageId: target.messageId };
  for (const [index, frame] of (await frames(api => api.turnChanges.list(owner))).entries()) {
    await expect(replay(frame, index)).resolves.toEqual({ ok: true, entries: [] });
  }
  const unavailable = { ok: false, error: t('本轮改动快照不可用') };
  for (const [index, frame] of (await frames(api => api.turnChanges.diff(legacy, 'a.ts'))).entries()) {
    await expect(replay(frame, index)).resolves.toEqual(unavailable);
  }
  for (const [index, frame] of (await frames(api => api.turnChanges.revert(legacy))).entries()) {
    await expect(replay(frame, index)).resolves.toEqual({ ...unavailable, restored: [], conflicts: [] });
  }
  expect(bridge.diff).not.toHaveBeenCalled();
});

it.each(['install', 'uninstall'] as const)('validates the same package key for %s', async method => {
  const requests = await frames(api => api.extensionCenter[method]('org/pkg'));
  expect(requests[0]).toEqual({ channel: 'extensionCenter:' + method, args: [{ packageKey: 'org/pkg' }] });
  for (const [index, frame] of requests.entries()) {
    await expect(replay(frame, index)).resolves.toEqual({ ok: true, packageKey: 'org/pkg' });
    await expect(replay({ ...frame, args: ['org/pkg'] }, index)).rejects.toThrow('Invalid extension request');
    await expect(replay({ ...frame, args: [{ packageKey: '' }] }, index)).rejects.toThrow('Invalid package key');
  }
  expect(method === 'install' ? install : uninstall).toHaveBeenCalledTimes(2);
});

it('keeps the default refresh flag and an explicit refresh', async () => {
  for (const refresh of [undefined, false, true]) {
    const requests = await frames(api => api.extensionCenter.list(refresh));
    for (const [index, frame] of requests.entries()) {
      await expect(replay(frame, index)).resolves.toEqual({ force: Boolean(refresh) });
      await expect(replay({ ...frame, args: [null] }, index)).rejects.toThrow('Invalid extension center refresh flag');
    }
  }
});

const followup = { type: 'followup', text: 'Explain' } as const;
const aliases: [string, (api: WorkbenchApi) => Promise<unknown>][] = [
  ['chat:sessions:list', api => api.chat.sessionsList('ws')],
  ['chat:session:open', api => api.chat.sessionOpen('ws', 'history')],
  ['chat:session:rename', api => api.chat.sessionRename('ws', 'history', 'New name')],
  ['chat:session:delete', api => api.chat.sessionDelete('ws', 'history')],
  ['workspaceFile:get-for-workspace', api => api.workspaceFile.getForWorkspace('ws')],
  ['claude:status', api => api.agentSession.claudeStatus()],
  ['uiWidget:list', api => api.uiWidgets.list('session')],
  ['uiWidget:read', api => api.uiWidgets.read('card')],
  ['uiWidget:save', api => api.uiWidgets.save('card', { presentation: { collapsed: true } })],
  ['uiWidget:action', api => api.uiWidgets.action('card', followup, {})],
  ['uiWidget:session-action', api => api.uiWidgets.sessionAction('card', followup, {})]
];
it.each(aliases)('routes %s with the same positional arguments', async (channel, send) => {
  const [, remote] = await frames(send);
  expect(remote.channel).toBe(channel);
  expect(isWebIpcAllowed(channel, remote.args)).toBe(true);
});

it('does not send a widget receipt as a desktop window or operate the host browser or clipboard', async () => {
  const calls: Array<(api: WorkbenchApi) => Promise<unknown>> = [
    api => api.uiWidgets.receipt('card', { status: 'rendered', visible: true }, 'source'),
    api => api.uiWidgets.releaseReceipt('card', 'source'),
    api => api.uiWidgets.action('card', { type: 'copy', text: 'host clipboard' }, {}),
    api => api.uiWidgets.sessionAction('card', { type: 'openUrl', url: 'https://example.com' }, {})
  ];
  for (const send of calls) {
    const [, remote] = await frames(send);
    expect(isWebIpcAllowed(remote.channel, remote.args), remote.channel).toBe(false);
  }
  expect(isWebIpcAllowed('uiWidget:guest-read', [])).toBe(false);
});

it('preserves a single-runtime preflight instead of triggering a full scan', async () => {
  for (const id of ['pi', undefined]) {
    const [, remote] = await frames(api => api.runtimes.preflight(id));
    expect(remote.args).toEqual([id ? { id } : {}]);
  }
});

it('keeps desktop-only calls behind the host policy', async () => {
  const quit = vi.fn();
  handle('app:quit', quit);
  await expect(invokeIpcChannel('app:quit', [], { id: 'web', kind: 'web', isAlive: () => true }))
    .rejects.toThrow(/Web IPC permission denied/);
  expect(quit).not.toHaveBeenCalled();
});
