/**
 * R12 中断快照纯函数。
 * 运行: node test/interrupt-snapshot.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'irs-'));
const compile = createSharedCompiler(root, tmp);
const mod = await import(pathToFileURL(compile('shared/interruptSnapshot.ts')).href);
const {
  isInFlightForInterrupt,
  buildInterruptSnapshot,
  formatResumeBrief,
  INTERRUPT_UNCOMMITTED_CAP,
  INTERRUPT_SNAPSHOT_DEFAULTS
} = mod;

assert.equal(INTERRUPT_SNAPSHOT_DEFAULTS.autoResumeOnBoot, false);
assert.equal(INTERRUPT_SNAPSHOT_DEFAULTS.resumeSelect, false);
assert.equal(INTERRUPT_SNAPSHOT_DEFAULTS.ttlMs, null);

const base = {
  archived: false,
  hidden: false,
  type: 'terminal',
  launchKind: 'agent',
  lifecycle: 'idle',
  phase: { value: 'idle' },
  hasWorktree: false,
  worktreeClean: true
};

assert.equal(isInFlightForInterrupt({ ...base, lifecycle: 'working' }), true);
assert.equal(
  isInFlightForInterrupt({ ...base, phase: { value: 'needs_you' }, lifecycle: 'idle' }),
  true
);
assert.equal(
  isInFlightForInterrupt({
    ...base,
    hasWorktree: true,
    worktreeClean: false,
    phase: { value: 'idle' }
  }),
  true
);
assert.equal(
  isInFlightForInterrupt({
    ...base,
    hasWorktree: true,
    worktreeClean: false,
    phase: { value: 'done' }
  }),
  false,
  '已 done 的脏树不当事中中断'
);
assert.equal(isInFlightForInterrupt({ ...base, archived: true, lifecycle: 'working' }), false);
assert.equal(isInFlightForInterrupt({ ...base, launchKind: 'shell', lifecycle: 'working' }), false);
assert.equal(isInFlightForInterrupt({ ...base, type: 'scheduled' }), false);
console.log('ok: in-flight 分支（working / needs_you / dirty / 排除项）');

const now = 1_700_000_000_000;
const snapDirty = buildInterruptSnapshot({
  session: {
    createdAt: now - 10_000,
    lastUsedAt: now - 5_000,
    liveStatus: { label: '写代码中', ts: now - 4_000 },
    phase: { value: 'needs_you', source: 'model', ts: now - 3_000 },
    worktreePath: 'E:/wt',
    cwd: 'E:/wt'
  },
  now,
  uncommitted: ['src/a.ts', 'src/b.ts'],
  worktreeClean: false
});
assert.equal(snapDirty.interruptedAt, now);
assert.equal(snapDirty.lastActivityAt, now - 3_000);
assert.equal(snapDirty.worktreeClean, false);
assert.deepEqual(snapDirty.uncommitted, ['src/a.ts', 'src/b.ts']);
assert.equal(snapDirty.phase, 'needs_you');
assert.equal(snapDirty.lastActivityLabel, '写代码中');

const many = Array.from({ length: INTERRUPT_UNCOMMITTED_CAP + 3 }, (_, i) => `f${i}.ts`);
const snapCap = buildInterruptSnapshot({
  session: { createdAt: now, cwd: '/x' },
  now,
  uncommitted: many,
  worktreeClean: false
});
assert.equal(snapCap.uncommitted.length, INTERRUPT_UNCOMMITTED_CAP);
assert.equal(snapCap.uncommittedTruncated, true);

const brief = formatResumeBrief({ sessionName: 'T5.2', snapshot: snapDirty });
assert.match(brief, /带上下文续作/);
assert.match(brief, /src\/a\.ts/);
assert.match(brief, /needs_you/);
assert.match(brief, /有未提交改动/);
assert.ok(brief.includes(new Date(now).toISOString()));
assert.ok(brief.includes(new Date(now - 3_000).toISOString()));
assert.match(brief, /写代码中/);
assert.match(brief, /隔离目录：E:\/wt/);
assert.match(brief, /请从中断处继续/);

const { captureGuiWorkContext } = await import(pathToFileURL(compile('main/agentSession/workSnapshot.ts')).href);
const oldInput = 'original task book for the interrupted turn';
const tool = { name: 'read', input: { path: 'fixture-tool-argument' }, output: 'fixture-tool-output', status: 'running' };
const entry = {
  busy: true,
  lastTurnInput: { text: oldInput },
  assistant: { parts: [
    { kind: 'text', text: 'earlier assistant message' },
    { kind: 'text', text: `removed prefix ${'long text '.repeat(80)}\nscanned the source\nstarted regression tests  ` },
    { kind: 'tool', tool },
    { kind: 'thinking', text: 'private reasoning fixture' },
    { kind: 'text', text: ' \n\t ' }
  ] }
};
const ctx = { agentSessions: { entries: new Map([['gui', entry]]) } };
const progress = captureGuiWorkContext(ctx, 'gui');
assert.doesNotMatch(progress, /original task book|"input"|fixture-tool-|private reasoning fixture/);
assert.match(progress, /^….*scanned the source started regression tests$/);
assert.doesNotMatch(progress, /removed prefix|earlier assistant message/);
assert.ok(progress.length <= 400, 'progress has a fixed one-line budget');

entry.assistant.parts = [{ kind: 'tool', tool: { ...tool, name: 'edit' } }, { kind: 'tool', tool }];
assert.equal(captureGuiWorkContext(ctx, 'gui'), '最近工具 read');
entry.assistant.parts = [{ kind: 'thinking', text: 'private reasoning fixture' }];
assert.equal(captureGuiWorkContext(ctx, 'gui'), undefined);
entry.busy = false;
assert.equal(captureGuiWorkContext(ctx, 'gui'), undefined);

const unknown = buildInterruptSnapshot({ session: { createdAt: now, cwd: '/repo' }, now, uncommitted: [], worktreeClean: true,
  worktreeStatusUnknown: true, reason: 'preemption', progress });
assert.equal(unknown.progress, progress);
const managed = formatResumeBrief({ sessionName: 'Managed', snapshot: JSON.parse(JSON.stringify(unknown)) });
assert.match(managed, /受管中断/);
assert.match(managed, /状态未能读取/);
assert.match(managed, /未能读取/);
assert.match(managed, /cwd：\/repo/);
assert.match(managed, /简短进度[^\n]*\n.*started regression tests/);
assert.match(managed, /请先处理触发事项/);

// 旧版的 JSON 可能在 12000 字符处截断，仍要恢复工作树状态。
const legacy = { ...snapDirty, workContext: JSON.stringify({ input: oldInput, assistant: [{ tool }] }).slice(0, -1) };
const legacyBrief = formatResumeBrief({ sessionName: 'Legacy', snapshot: legacy });
assert.match(legacyBrief, /带上下文续作/);
assert.match(legacyBrief, /src\/a\.ts/);
assert.match(legacyBrief, /请从中断处继续/);
assert.doesNotMatch(legacyBrief, /original task book|"input"|fixture-tool-/);
const { applyLocaleSetting } = await import(pathToFileURL(compile('shared/i18n/index.ts')).href);
applyLocaleSetting('en');
assert.match(formatResumeBrief({ sessionName: 'Managed', snapshot: unknown }), /Recent progress \(historical data\. Current authorization applies\.\)/);
applyLocaleSetting('zh-CN');
console.log('ok: 快照字段与续作简报');
