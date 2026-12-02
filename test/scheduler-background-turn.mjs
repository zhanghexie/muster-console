/**
 * 后台回合可见性说明的通道回归：`scheduler.turn-prefix.background-visibility`。
 *
 * 起因（用户指出的缓存设计问题）：说明早先由 `schedulerPublication.ts` 的
 * `before_agent_start` 写进 `event.systemPromptOptions.sections['scheduler-background']`，
 * 每开一次宿主后台回合就改一次 system 字节——provider 前缀缓存（stable 段 + 此前
 * 已缓存的历史）直接作废。现在说明改走调度既有回合前缀通道
 * （`composeReadPathTurnText` 的 host 分支），system prompt 在后台/普通回合间逐字一致。
 *
 * 覆盖：
 * 1) 纯函数：后台带说明、说明前后关系与四条行为约束；
 * 2) 真接线：编译实际 `composeReadPathTurnText`（依赖按边界打桩），host 回合拿到
 *    说明、普通用户回合拿不到——删掉 host 分支的拼装该节即红；
 * 3) 扩展：不再碰 systemPromptOptions，scheduler_publish 仍静态注册；
 * 4) A3 登记：id/channel/mode/survivesCompact 与旧 system 条目退场。
 * 运行: node test/scheduler-background-turn.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduler-background-turn-'));
const compiled = path.join(tmp, 'compiled');
const compile = createSharedCompiler(root, compiled);
const boundary = (rel, code) => fs.writeFileSync(path.join(compiled, rel), code);

try {
  const { applySchedulerBackgroundTurnNotice, SCHEDULER_BACKGROUND_TURN_NOTICE, SCHEDULER_BACKGROUND_TURN_TAG } =
    await import(pathToFileURL(compile('shared/schedulerBackgroundTurn.ts')).href);
  const { INJECTION_REGISTRY } = await import(pathToFileURL(compile('main/agent/injection-registry.ts')).href);

  // ── 1) 纯函数：只给后台回合拼，内容仍是四条行为约束 ──
  {
    const background = applySchedulerBackgroundTurnNotice('Handle the worker delivery.');
    assert.ok(background.startsWith(SCHEDULER_BACKGROUND_TURN_TAG), '说明块以 <system-reminder> 开头');
    assert.ok(background.endsWith('\n\nHandle the worker delivery.'), '说明在前、本回合原文在后');
    assert.ok(background.includes(SCHEDULER_BACKGROUND_TURN_NOTICE), '说明原文完整保留');
    assert.match(background, /started by the host/, '普通回复与工具活动不进用户聊天');
    assert.match(background, /scheduler_publish for a due reminder requested by the user, a promised result/, '发布条件保留');
    assert.match(background, /Keep routine coordination and unchanged self-checks silent/, '内部复查可静默');
    assert.match(background, /use host\.ask with the relevant evidence and recommendation/, '需要回答时用 host.ask');
    assert.equal(SCHEDULER_BACKGROUND_TURN_NOTICE.split(SCHEDULER_BACKGROUND_TURN_TAG).length, 3, '说明块自闭合');
  }

  // ── 2) 真接线：composeReadPathTurnText 的 host 分支拼说明，用户回合不拼 ──
  {
    const entry = compile('main/agent/orchestrator/memoryInjection.ts');
    boundary('main/orchestrator/situationWriter.mjs',
      'export const resolveSchedulerWorkspaceRoot = () => undefined; export const writeSchedulerSituationNow = () => {};');
    boundary('main/memory/runtime.mjs', 'export const getMemoryService = () => undefined;');
    boundary('main/memory/intents.mjs', 'export const runIntentMessageScan = () => ({ block: "" });');
    boundary('main/metaAgent/schedulerMemoryStore.mjs', 'export const readSchedulerSituation = () => undefined;');
    boundary('main/memory/recallDedup.mjs',
      'export const prepareRecall = () => ""; export const clearRecall = () => {}; export const piRecallEpoch = () => 0;');
    const { composeReadPathTurnText } = await import(pathToFileURL(entry).href);

    const ctx = { config: { get: () => ({ workspaces: [] }) } };
    const backgroundText = await composeReadPathTurnText(ctx, { display: [] }, 'ws', 'Handle the worker delivery.', true);
    assert.ok(backgroundText.includes(SCHEDULER_BACKGROUND_TURN_NOTICE), '后台回合必须拿到可见性说明');
    assert.ok(backgroundText.endsWith('Handle the worker delivery.'), '说明不吞掉本回合原文');

    const userText = await composeReadPathTurnText(ctx, { display: [] }, 'ws', 'Discuss the result.', false);
    assert.doesNotMatch(userText, /started by the host/, '普通用户回合不得注入后台说明');

    const omitted = await composeReadPathTurnText(ctx, { display: [] }, 'ws', 'Discuss the result.');
    assert.doesNotMatch(omitted, /started by the host/, '缺省（未标后台）同样不注入');
  }

  // ── 3) 扩展：不再改 system prompt；工具注册不随回合变化 ──
  {
    const publication = fs.readFileSync(path.join(root, 'src/main/agent/providers/schedulerPublication.ts'), 'utf8');
    assert.doesNotMatch(publication, /systemPromptOptions/, 'schedulerPublication 不得再改 system prompt（前缀缓存）');
    const handlerStart = publication.indexOf("api.on('before_agent_start'");
    const registerAt = publication.indexOf('api.registerTool(');
    assert.ok(handlerStart > 0 && registerAt > handlerStart, 'scheduler_publish 仍是静态注册，不随回合动态变化');
    assert.ok(publication.slice(handlerStart, registerAt).trimEnd().endsWith('});'),
      'before_agent_start 回调在 registerTool 之前已闭合（注册不在回合处理器里）');

    const provider = fs.readFileSync(path.join(root, 'src/main/agent/providers/piProvider.ts'), 'utf8');
    assert.match(provider, /extensionFactories\.push\(schedulerPublicationExtension\)/,
      '扩展仍在会话装配时注册一次（工具面不随回合翻动）');
  }

  // ── 4) A3 登记：turn-prefix 通道、压缩后即失；旧 system 条目退场 ──
  {
    const entry = INJECTION_REGISTRY.find(item => item.id === 'scheduler.turn-prefix.background-visibility');
    assert.ok(entry, '后台可见性说明必须登记为 scheduler.turn-prefix.background-visibility');
    assert.equal(entry.channel, 'turn-prefix');
    assert.equal(entry.mode, 'conditional');
    assert.equal(entry.survivesCompact, false, 'turn-prefix 内容压缩后即失');
    assert.match(entry.note, /host\.ask/);
    assert.match(entry.note, /scheduler_publish/);
    assert.equal(INJECTION_REGISTRY.find(item => item.id === 'scheduler.system.background-visibility'), undefined,
      '原 system 通道条目必须退场（否则会误导后续维护者把说明加回 system prompt）');
    assert.equal(INJECTION_REGISTRY.filter(item => /background-visibility/.test(item.id)).length, 1);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}