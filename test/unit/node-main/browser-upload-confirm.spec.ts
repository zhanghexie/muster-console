import { beforeEach, expect, it, vi } from 'vitest';
import type { AppContext } from '../../../src/main/context';
const fixture = vi.hoisted(() => ({
  objects: [{ path: '/allowed/a.txt', sha256: 'digest', size: 3 }],
  cleanup: vi.fn(async () => {}), assigned: vi.fn(), current: vi.fn()
}));
vi.mock('electron', () => ({ app: { getPath: () => '/temporary' } }));
vi.mock('../../../src/main/browser/uploadScope', () => ({ uploadScope: () => ({ cwd: '/allowed', dirs: ['/allowed'], assertCurrent: fixture.current }) }));
vi.mock('../../../src/main/browser/uploadFiles', () => ({ snapshotUploadFiles: async () => ({ paths: ['/snapshot/a.txt'], objects: fixture.objects, cleanup: fixture.cleanup }) }));
vi.mock('../../../src/main/browser/agentTools', () => ({ BrowserAgentTools: class {
  async upload(_tab: string, _target: string, _paths: string[], _hashes: string[], assertCurrent: () => void, authorize: (destination: unknown) => Promise<void>) {
    await authorize({ documentUrl: 'https://site.test/', frameUrl: 'https://frame.test/' });
    assertCurrent(); fixture.assigned(); return { ok: true };
  }
} }));
import { browserHost } from '../../../src/main/capabilities/hosts/browser';
beforeEach(() => { vi.clearAllMocks(); });
it('requires explicit confirmation of the exact upload destination and file snapshot', async () => {
  const confirm = vi.fn(async (..._args: unknown[]) => ({ confirmed: false }));
  const ctx = { browser: {}, ui: { confirm } } as unknown as AppContext;
  await expect(browserHost['browser.upload'](ctx, { tabId: 'tab', target: '#file', files: ['/allowed/a.txt'] })).rejects.toThrow('not authorized');
  expect(fixture.assigned).not.toHaveBeenCalled(); expect(fixture.cleanup).toHaveBeenCalledOnce();
  expect(confirm.mock.calls[0][1]).toContain('https://frame.test/');
  expect(confirm.mock.calls[0][1]).toContain('digest');
});
it('rechecks cancellation after confirmation and always releases snapshots', async () => {
  const controller = new AbortController();
  const ctx = { browser: {}, ui: { confirm: async () => { controller.abort(); return { confirmed: true }; } } } as unknown as AppContext;
  await expect(browserHost['browser.upload'](ctx, { tabId: 'tab', target: '#file', files: ['/allowed/a.txt'] }, { signal: controller.signal })).rejects.toThrow();
  expect(fixture.assigned).not.toHaveBeenCalled(); expect(fixture.cleanup).toHaveBeenCalledOnce();
});
it('rejects a superseded Worker approval before assigning files', async () => {
  let current = true;
  const ctx = { browser: {}, ui: { confirm: async () => { current = false; return { confirmed: true }; } } } as unknown as AppContext;
  await expect(browserHost['browser.upload'](ctx, { tabId: 'tab', target: '#file', files: ['/allowed/a.txt'] }, {
    assertCurrent() { if (!current) throw new Error('stale_delivery'); }
  })).rejects.toThrow('stale_delivery');
  expect(fixture.assigned).not.toHaveBeenCalled();
  expect(fixture.cleanup).toHaveBeenCalledOnce();
});
