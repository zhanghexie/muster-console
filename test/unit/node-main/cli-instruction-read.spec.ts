import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

vi.mock('../../../src/main/workspaceExecutionContext', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/main/workspaceExecutionContext')>(),
  assertWorkspaceExecutionContextCurrent: vi.fn()
}));

import { grantCliInstructionReads } from '../../../src/main/cliRuns/instructionRead';
import { createSchedulerDirectoryExtension } from '../../../src/main/agent/providers/directoryExtension';
import { sourcePathKey } from '../../../src/main/workspacePaths';
import type { AppContext } from '../../../src/main/context';
import type { WorkspaceExecutionContext } from '../../../src/shared/workspaceExecutionContext';

it('allows the admitted native read but rejects writes, unrelated files and swapped task files', async () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-cli-instructions-'));
  try {
    const workspace = path.join(fixture, 'workspace');
    const authorized = path.join(fixture, 'task.txt');
    const unrelated = path.join(fixture, 'other.txt');
    const replaced = path.join(fixture, 'replacement.txt');
    fs.mkdirSync(workspace);
    fs.writeFileSync(authorized, 'the granted task');
    fs.writeFileSync(unrelated, 'unrelated task');
    fs.writeFileSync(replaced, 'new file at the same path');
    const grant = grantCliInstructionReads([authorized]);
    const directory = { path: workspace, physicalPath: sourcePathKey(fs.realpathSync(workspace)) };
    const context: WorkspaceExecutionContext = {
      workspaceId: 'alpha', workspaceName: 'Alpha', rootsRevision: 1, sourceRootId: 'source',
      cwd: workspace, controlRoot: workspace, controlPhysicalPath: directory.physicalPath,
      readableDirectories: [directory], writableDirectories: [directory], roots: [], mappings: []
    };
    let callback!: (event: { toolName: string; input: Record<string, string> }) => Promise<unknown>;
    const api = { on: (_event: string, handler: typeof callback) => { callback = handler; } } as unknown as ExtensionAPI;
    const ctx = { config: { get: () => ({}) }, cliInstructionReadAllowed: (id: string, candidate: string) => id === 'alpha' && grant(candidate) } as AppContext;
    createSchedulerDirectoryExtension(ctx, context)(api);
    expect(grant(authorized)).toBe(true);
    expect(grant(unrelated)).toBe(false);
    await expect(callback({ toolName: 'read', input: { path: authorized } })).resolves.toBeUndefined();
    await expect(callback({ toolName: 'read', input: { path: unrelated } })).resolves.toMatchObject({ block: true });
    await expect(callback({ toolName: 'write', input: { path: authorized, content: 'replacement' } })).resolves.toMatchObject({ block: true });
    fs.renameSync(replaced, authorized);
    expect(grant(authorized)).toBe(false);
    await expect(callback({ toolName: 'read', input: { path: authorized } })).resolves.toMatchObject({ block: true });
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }
});
