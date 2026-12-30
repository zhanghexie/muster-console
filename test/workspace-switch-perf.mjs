/**
 * 跨工作区跳转主进程性能与原子激活回归：
 * 1. applyWorkspaceSwitchActivation 传 syncWatches:false + targetSessionId 时：
 *    - 跳过冗余全仓 syncFsWatches()；
 *    - 原子激活 targetSessionId（不调用 adoptActiveForWorkspace 误选目标区旧会话）；
 *    - 仅广播一次 sessions:changed，并在 workspaces:changed 之后发 sessions:reveal，同时在回执附带 sessions/activeId/targetSessionActivated；
 *    - targetSessionId 激活失败时安全回落 adoptActiveForWorkspace 且 targetSessionActivated 为 undefined；
 * 2. ensureWorkspaceMetaAgent 相同 (root, rootsRevision) 重复切区时零同步磁盘检查，rootsRevision 变化后自动重检；
 * 3. startGitReflogWatches().sync() 在 50 个同仓隔离会话下按规范路径去重，仅查 1 次 readGitDirectories / realpathSync.native 且不调用 listByWorkspace。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-switch-perf-'));
const compileDir = path.join(tmp, 'compile');
const compile = createSharedCompiler(root, compileDir);

try {
  // ---- 1. applyWorkspaceSwitchActivation 原子激活 + 跳冗余 watcher + 事件序 ----
  const helpersPath = compile('main/ipc/helpers.ts');
  const { applyWorkspaceSwitchActivation } = await import(pathToFileURL(helpersPath).href);

  const wsA = path.join(tmp, 'ws-a');
  const wsB = path.join(tmp, 'ws-b');
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(wsB, { recursive: true });

  {
    const events = [];
    let syncWatchesCalls = 0;
    let adoptCalls = 0;
    let rememberCalls = 0;
    let selectCalls = [];
    let listCalls = 0;
    const rows = [
      { id: 's-a1', workspaceId: 'ws-a', type: 'terminal', name: 'A1' },
      { id: 's-b1', workspaceId: 'ws-b', type: 'terminal', name: 'B1' },
      { id: 's-b2', workspaceId: 'ws-b', type: 'terminal', name: 'B2' }
    ];
    let activeId = 's-a1';
    const ctx = {
      config: {
        get: () => ({
          activeWorkspaceId: 'ws-b',
          workspaces: [
            { id: 'ws-a', path: wsA, name: 'A', rootsRevision: 1 },
            { id: 'ws-b', path: wsB, name: 'B', rootsRevision: 1 }
          ]
        })
      },
      notify: { push: () => {} },
      themes: {
        applyChrome: () => {},
        payload: () => ({ active: 'dark', themes: [] })
      },
      schedulerStatus: { list: () => ({ 'ws-b': { phase: 'idle' } }) },
      sessions: {
        get activeId() { return activeId; },
        isSelectableInWorkspace: (id, wsId) => rows.some(r => r.id === id && r.workspaceId === wsId),
        rememberActiveBeforeWorkspaceSwitch: () => { rememberCalls++; },
        adoptActiveForWorkspace: () => { adoptCalls++; activeId = 's-b1'; },
        select: async (id, opts) => {
          selectCalls.push({ id, opts });
          activeId = id;
          return rows.find(r => r.id === id);
        },
        list: () => { listCalls++; return rows; },
        boardQueues: () => [],
        broadcastSnapshot: () => {
          listCalls++;
          const payload = { sessions: rows, boardQueues: [], activeId };
          events.push(['sessions:changed', activeId]);
          return payload;
        },
        broadcast: () => { events.push(['sessions:broadcast', activeId]); }
      },
      getWindow: () => ({
        webContents: {
          send: (ch, payload) => {
            events.push([ch, ch === 'sessions:reveal' ? payload.sessionId : payload?.activeWorkspaceId]);
          }
        }
      })
    };
    const orchestrator = { bindWorkspace: () => { events.push(['orchestrator:bind', 'ws-b']); } };
    const result = await applyWorkspaceSwitchActivation(
      ctx,
      orchestrator,
      () => { syncWatchesCalls++; },
      { ok: true, workspaces: ctx.config.get().workspaces, activeWorkspaceId: 'ws-b' },
      { syncWatches: false, targetSessionId: 's-b2' }
    );

    assert.equal(result.ok, true);
    assert.equal(result.targetSessionActivated, true, '目标会话必须标记已原子激活');
    assert.equal(result.activeId, 's-b2', '回执 activeId 必须是目标会话');
    assert.equal(result.sessions?.length, 3, '回执必须附带 sessions 快照免二次 list');
    assert.equal(syncWatchesCalls, 0, '纯切工作区不得触发全仓 syncFsWatches');
    assert.equal(adoptCalls, 0, '传入有效 targetSessionId 时不得先误选旧会话');
    assert.equal(rememberCalls, 1, '切换前必须记住离开工作区的原会话');
    assert.equal(listCalls, 1, '主进程只计算一次 sessions.list()');
    assert.deepEqual(selectCalls, [{ id: 's-b2', opts: { suppressBroadcast: true, suppressReveal: true } }]);
    const channels = events.map(e => e[0]);
    assert.ok(channels.indexOf('sessions:changed') < channels.indexOf('sessions:reveal'), 'sessions:changed 必须先于 sessions:reveal');
    assert.ok(channels.indexOf('workspaces:changed') < channels.indexOf('sessions:reveal'), 'workspaces:changed 必须先于 sessions:reveal');
    assert.equal(events.find(e => e[0] === 'sessions:reveal')?.[1], 's-b2');

    // 回落测试：targetSessionId select 抛错时安全回落 adoptActiveForWorkspace 且 targetSessionActivated 不置 true
    ctx.sessions.select = async () => { throw new Error('worktree busy'); };
    const fallbackRes = await applyWorkspaceSwitchActivation(
      ctx,
      orchestrator,
      () => { syncWatchesCalls++; },
      { ok: true, workspaces: ctx.config.get().workspaces, activeWorkspaceId: 'ws-b' },
      { syncWatches: false, targetSessionId: 's-b2' }
    );
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.targetSessionActivated, undefined);
    assert.equal(adoptCalls, 1, '目标会话激活失败必须回落默认选中');
    assert.equal(fallbackRes.activeId, 's-b1');
  }

  // ---- 2. ensureWorkspaceMetaAgent 按 (root, rootsRevision) 记忆避免切区重复盘检 ----
  {
    const ensurePath = compile('main/metaAgent/ensureForApp.ts');
    fs.writeFileSync(path.join(compileDir, 'main/agent/declarationTrustSources.mjs'), 'export function registerPendingPhaseOne() {}\n');
    const { ensureWorkspaceMetaAgent } = await import(pathToFileURL(ensurePath).href);
    const dir = path.join(tmp, 'meta-cache');
    fs.mkdirSync(dir, { recursive: true });
    let revision = 1;
    const cfgObj = {
      get: () => ({
        activeWorkspaceId: 'w-cache',
        workspaces: [{ id: 'w-cache', path: dir, rootsRevision: revision }]
      })
    };
    const ctx = { config: cfgObj, notify: { push: () => {} } };

    ensureWorkspaceMetaAgent(ctx, dir);

    let diskHits = 0;
    const origStat = fs.statSync;
    const origExists = fs.existsSync;
    fs.statSync = function (p, ...rest) {
      if (String(p).includes('meta-cache')) diskHits++;
      return origStat.call(this, p, ...rest);
    };
    fs.existsSync = function (p) {
      if (String(p).includes('meta-cache')) diskHits++;
      return origExists.call(this, p);
    };
    try {
      // 同 revision 重复切回：零磁盘 syscall
      ensureWorkspaceMetaAgent(ctx, dir);
      ensureWorkspaceMetaAgent(ctx, dir);
      assert.equal(diskHits, 0, '同 revision 重复切换工作区不应再触发 ensureWorkspaceMetaAgent 磁盘检查');

      // rootsRevision 递增：必须重新穿透检查
      revision = 2;
      ensureWorkspaceMetaAgent(ctx, dir);
      assert.ok(diskHits > 0, 'rootsRevision 变化后必须重新校验');
    } finally {
      fs.statSync = origStat;
      fs.existsSync = origExists;
    }
  }

  // ---- 3. startGitReflogWatches().sync() 对大量同仓隔离会话去重 + 零 listByWorkspace 投影 ----
  {
    const eventsPath = compile('main/orchestrator/events.ts');
    const { startGitReflogWatches } = await import(pathToFileURL(eventsPath).href);
    const repoDir = path.join(tmp, 'shared-repo');
    fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
    let listByWorkspaceCalls = 0;
    let realpathHits = 0;
    const origRealpath = fs.realpathSync.native;
    fs.realpathSync.native = function (p, ...rest) {
      if (String(p).includes('shared-repo')) realpathHits++;
      return origRealpath.call(this, p, ...rest);
    };
    let watches;
    try {
      const ctx = {
        config: {
          get: () => ({
            workspaces: [{ id: 'w1', path: repoDir, rootsRevision: 1 }]
          })
        },
        sessions: {
          listByWorkspace: () => { listByWorkspaceCalls++; return []; },
          // 模拟 50 个同仓隔离会话重复指向同一个 mainRepo
          listWorktreeRepoPathsByWorkspace: () => Array.from({ length: 50 }, () => repoDir)
        }
      };
      watches = startGitReflogWatches(ctx, { onGitReflog: () => {} });
      assert.equal(listByWorkspaceCalls, 0, 'reflog sync 应走 listWorktreeRepoPathsByWorkspace，不再对全量会话调 project()');
      assert.equal(realpathHits, 1, '50 个同仓会话去重后只应调用 1 次 realpathSync.native');
    } finally {
      fs.realpathSync.native = origRealpath;
      await watches?.shutdown();
    }
  }

  console.log('workspace-switch-perf: 3 组断言全过');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
