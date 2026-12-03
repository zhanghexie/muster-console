import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '../../../src/main/context';
import { composerBrowserUrlDigest, encodeComposerObjectReference } from '../../../src/shared/composerObjectReferences';
import { prepareComposerObjectReferences, assertPendingTaskReferencesSupported } from '../../../src/main/tasks/composerObjectReferences';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as runtimeCapabilities from '../../../src/shared/agentRuntimeCapabilities';

const panel = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../../../src/main/capabilities/hosts/panel', () => ({ readPanelSnapshot: panel.read }));

const session = { id: 's', workspaceId: 'w', name: '改名后的会话' };
const actor = { id: 'receiver', workspaceId: 'w', name: '接收者' };
const live = (id: string) => id === 's' ? session : id === 'receiver' ? actor : undefined;
const ctx = { workspaces: { list: () => [{ id: 'w' }] }, sessions: { get: (id: string) => live(id) ? { ...live(id) } : undefined, peek: live } } as unknown as AppContext;
const webUrl = 'https://name:password@example.com/report?access_token=private#secret';
const web = { kind: 'open-tab' as const, workspaceId: 'w', tabId: 't', title: '报告',
  target: { kind: 'web' as const, browserId: 'b', urlDigest: composerBrowserUrlDigest(webUrl) } };

beforeEach(() => {
  panel.read.mockReset();
  panel.read.mockResolvedValue({ ok: true, snapshot: { right: { tabs: [{ id: 't', content: { kind: 'web', browserId: 'b', url: webUrl } }] } } });
});
describe('typed object delivery boundary', () => {
  it('checks the actual receiver runtime again when persisted references are delivered', async () => {
    const restrictedActor = { ...actor, runtime: 'pi' };
    const restricted = { ...ctx, sessions: { peek: () => restrictedActor, get: () => ({ ...restrictedActor }) } } as unknown as AppContext;
    const capabilities = vi.spyOn(runtimeCapabilities, 'getChatCapabilities').mockReturnValue({ ...runtimeCapabilities.getChatCapabilities('pi'), hostToolsAvailable: false });
    try {
      await expect(prepareComposerObjectReferences(restricted, 'w', encodeComposerObjectReference(web), 'receiver')).rejects.toThrow('没有对象读取入口');
      expect(panel.read).not.toHaveBeenCalled();
    } finally { capabilities.mockRestore(); }
  });
  it('never forwards opaque references through prelaunch task/CLI prompt paths without a receiver lease', () => {
    expect(() => assertPendingTaskReferencesSupported('Read [File: "E:/产品 资料/hello.txt"]')).not.toThrow();
    expect(() => assertPendingTaskReferencesSupported(encodeComposerObjectReference(web))).toThrow('尚无可校验');
    expect(() => assertPendingTaskReferencesSupported(encodeComposerObjectReference({ kind: 'file', workspaceId: 'w', rootId: 'root', relativePath: 'hello.txt', title: 'hello.txt', directory: false, format: 'at' }))).toThrow('尚无可校验');
  });
  it('resolves source identity at delivery and retains legacy path-only wire styles with spaces', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'composer-file-refs-'));
    try {
      await fs.mkdir(path.join(root, '产品 资料'));
      await fs.writeFile(path.join(root, '产品 资料', 'hello world.txt'), 'fixture');
      const workspace = { id: 'w', path: root, openedAt: 1, name: 'fixture', roots: [{ id: 'root', path: root }], defaultRootId: 'root', controlRoot: root, rootsRevision: 4 };
      const fileCtx = { ...ctx, config: { get: () => ({ workspaces: [workspace], activeWorkspaceId: 'w' }) } } as unknown as AppContext;
      const file = { kind: 'file' as const, workspaceId: 'w', rootId: 'root', relativePath: '产品 资料/hello world.txt', title: 'hello world.txt', directory: false, rootsRevision: 4, format: 'at' as const };
      expect(await prepareComposerObjectReferences(fileCtx, 'w', encodeComposerObjectReference(file))).toBe('@' + path.join(root, '产品 资料', 'hello world.txt'));
      const folder = { ...file, relativePath: '产品 资料', title: '产品 资料/', directory: true, format: 'file' as const };
      const folderPath = path.join(root, '产品 资料').replace(/[\\/]?$/, '/');
      expect(await prepareComposerObjectReferences(fileCtx, 'w', encodeComposerObjectReference(folder))).toBe(`[File: ${JSON.stringify(folderPath)}]`);
      await expect(prepareComposerObjectReferences(fileCtx, 'w', encodeComposerObjectReference({ ...file, directory: true }))).rejects.toThrow('类型已变化');
      await expect(prepareComposerObjectReferences(fileCtx, 'w', encodeComposerObjectReference({ ...file, rootsRevision: 3 }))).rejects.toThrow('源目录已变化');
      await fs.unlink(path.join(root, '产品 资料', 'hello world.txt'));
      await expect(prepareComposerObjectReferences(fileCtx, 'w', encodeComposerObjectReference(file))).rejects.toThrow();
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
  it('refreshes the session display name without reading any history', async () => {
    const text = encodeComposerObjectReference({ kind: 'session', workspaceId: 'w', sessionId: 's', title: '旧标题' });
    const out = await prepareComposerObjectReferences(ctx, 'w', text, 'receiver');
    expect(out).toContain('改名后的会话');
    expect(out).toContain('host.sessions.observe');
    expect(panel.read).not.toHaveBeenCalled();
  });
  it('rejects deleted and cross-workspace queued references', async () => {
    const token = encodeComposerObjectReference({ kind: 'session', workspaceId: 'w', sessionId: 'deleted', title: 'deleted' });
    await expect(prepareComposerObjectReferences(ctx, 'w', token, 'receiver')).rejects.toThrow('删除');
    await expect(prepareComposerObjectReferences(ctx, 'other', encodeComposerObjectReference(web))).rejects.toThrow();
  });
  it('validates the authenticated current tab but never sends URL secrets', async () => {
    const out = await prepareComposerObjectReferences(ctx, 'w', encodeComposerObjectReference(web), 'receiver');
    expect(panel.read).toHaveBeenCalledOnce();
    expect(out).toContain('host.panel.run');
    expect(out).not.toContain('password');
    expect(out).not.toContain('access_token');
    expect(out).not.toContain('#secret');
    panel.read.mockResolvedValue({ ok: true, snapshot: { right: { tabs: [{ id: 't', content: { kind: 'web', browserId: 'b', url: 'https://example.com/next' } }] } } });
    await expect(prepareComposerObjectReferences(ctx, 'w', encodeComposerObjectReference(web), 'receiver')).rejects.toThrow('导航');
  });
  it('does not let a redacted snapshot or missing receiver bypass scope', async () => {
    panel.read.mockResolvedValue({ ok: true, snapshot: { right: { tabs: [{ id: 't', content: { kind: 'redacted' } }] } } });
    await expect(prepareComposerObjectReferences(ctx, 'w', encodeComposerObjectReference(web), 'receiver')).rejects.toThrow('读取范围');
    await expect(prepareComposerObjectReferences(ctx, 'w', encodeComposerObjectReference(web), 'missing')).rejects.toThrow('接收会话');
  });
});
