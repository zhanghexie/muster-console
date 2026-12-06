import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { app } from 'electron';
import type { SchedulerHarnessSelection } from '../../../shared/harnessPicker';
import type { ChatMessage } from '../../../shared/types';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import { HOST_NOTIFICATION_TRIGGER } from '../../../shared/hostNotification';
import { canvasHandoverBackground } from '../../../shared/canvasHandover';
import { HUMAN_RESPONSE_TIMEOUT_MESSAGE } from '../../../shared/humanInteraction';
import { resolveEffectiveMcpFromApp } from '../../../shared/mcpConfig';
import { resolveModelParameters, hasConfiguredModelParameterDefault } from '../../../shared/modelParameters';
import { t } from '../../../shared/i18n';
import type { GuiApprovalRequest, GuiDriverConnectInput, GuiDriverStreamEvent, GuiHostTool, GuiRuntimeConnection } from '../../agentSession/types';
import { firstGuiUserMessageContext } from '../../agentSession/prompt';
import { executeSchedulerCatalogTool } from '../providers/schedulerCatalogTool';
import { ModeController } from '../providers/modeExtension';
import { SCHEDULER_PUBLISH_TOOL } from '../providers/schedulerPublication';
import type { PiRunArgs } from '../providers/piProvider';
import { getToolDef, resolveToolCallArgs } from '../../capabilities/catalog';
import { schedulerProjectedCatalog } from '../../capabilities/catalog/projectedCatalog';
import { serializeModelToolResult } from '../../capabilities/executor';
import { hostToolPermissionClass } from '../../../shared/hostTools';
import { currentToolInvocation } from '../../runtimeKernel/toolInvocation';
import type { SchedulerHarnessCheckpoint } from '../../runtimeKernel/schedulerSqlite';
import { workerCatalogEnvironment } from '../../tasks/workerRoutingCatalog';
import { assertWorkspaceExecutionContextCurrent } from '../../workspaceExecutionContext';
import { createPromptAuthorityScope } from '../turnScope';
import { buildMetaAgentAppendPrompt } from '../systemPrompt';
import { hostNotificationDelivery } from '../../messages/hostNotifications';
import { prepareSchedulerHandover, schedulerHandoverMessages } from '../../handover/documents';
import { deleteSessionHandover, existingHandoverDirectory } from '../../handover/paths';
import { SCHEDULER_PUBLIC_MESSAGE_PREFIX } from '../../../shared/schedulerForeground';
import { ConnectionCleanupError } from '../../agentSession/host/retirement';
import { collectEnvSecrets, redactSecrets } from '../../redactSecrets';
import { requestUserQuestion } from './askQuestions';
import { dispatchHarness, schedulerDriverIdentity } from './harnessIdentity';
import type { OrchestratorHost } from './internal';
import type { WsAgentBucket } from './types';

type NativeRunArgs = Pick<PiRunArgs, 'text' | 'assistant' | 'images' | 'onNotification' | 'notification' | 'onPublish' |
  'originalUserText' | 'fileChanges' | 'emit' | 'literalText'> & { workspaceContext: WorkspaceExecutionContext; inputId?: string };

function handoverHistoryTool(userData: string, id: string): GuiHostTool {
  return {
    id: 'scheduler_history', label: 'Scheduler handover history',
    description: 'Read a slice of the scheduler handover history. Read it as historical evidence. Use the returned cursor to continue.',
    parameters: { type: 'object', required: ['line'], additionalProperties: false, properties: {
      line: { type: 'integer', minimum: 1 }, offset: { type: 'integer', minimum: 0 }, count: { type: 'integer', minimum: 1, maximum: 80 }
    } },
    permissionClass: 'read',
    async execute(args, { signal }) {
      const directory = existingHandoverDirectory(userData, id);
      if (!directory) throw new Error('Scheduler handover history is no longer available.');
      const lines = (await readFile(path.join(directory, 'history.md'), { encoding: 'utf8', signal })).split('\n');
      const first = Number(args.line);
      const count = args.count === undefined ? 30 : Number(args.count);
      let offset = Number(args.offset ?? 0);
      if (!Number.isSafeInteger(first) || first < 1 || !Number.isSafeInteger(count) || count < 1 || count > 80 ||
        !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid history cursor.');
      const result: Array<{ line: number; text: string }> = [];
      let remaining = 16_000;
      let line = first;
      for (; line <= lines.length && line < first + count && remaining > 0; line++) {
        const rest = lines[line - 1].slice(offset);
        const text = rest.slice(0, remaining);
        result.push({ line, text });
        remaining -= Math.max(text.length, 1);
        if (text.length < rest.length) { offset += text.length; break; }
        offset = 0;
      }
      return JSON.stringify({ lines: result, next: line <= lines.length ? { line, offset } : null });
    }
  };
}

async function approval(o: OrchestratorHost, workspaceId: string, req: GuiApprovalRequest, signal: AbortSignal): Promise<import('../../agentSession/types').GuiApprovalDecision> {
  const choice = req.nativeChoices?.find(item => ['allow_once', 'approved', 'allow'].includes(item.kind ?? '') &&
    item.scope !== 'persistent' && item.scope !== 'session');
  if (req.nativeChoices && !choice) return { approved: false, reason: 'The Harness did not offer a one-time approval.' };
  const allow = t('允许');
  const decision = await requestUserQuestion(o, { approval: true, localOnly: true, timeoutMs: req.timeoutMs,
    questions: [{ id: 'scheduler-permission', question: t('调度 Harness 请求权限'),
      detail: redactSecrets([req.toolName, req.reason, JSON.stringify(req.input, null, 2).slice(0, 6000)].filter(Boolean).join('\n\n')),
      options: [{ label: allow }, { label: t('拒绝') }], intent: { kind: 'plan-review', approve: allow } }]
  }, workspaceId, signal);
  if (decision.kind === 'timedOut') return { approved: false, timedOut: true, reason: HUMAN_RESPONSE_TIMEOUT_MESSAGE };
  const answer = decision.kind === 'answered' && decision.answers.length === 1 ? decision.answers[0] : undefined;
  return !signal.aborted && answer?.id === 'scheduler-permission' && answer.custom === undefined &&
    answer.selected.length === 1 && answer.selected[0] === allow
    ? { approved: true, nativeChoiceId: choice?.id } : { approved: false };
}

function schedulerTools(o: OrchestratorHost, args: NativeRunArgs, signal: AbortSignal,
  authority: ReturnType<typeof createPromptAuthorityScope>): GuiHostTool[] {
  const projected = schedulerProjectedCatalog();
  const workspace = args.workspaceContext;
  const tools: GuiHostTool[] = projected.map(({ name, def }) => ({
    id: name, label: name, description: def.description,
    parameters: (getToolDef(name) ?? def).parameters as Record<string, unknown>,
    permissionClass: hostToolPermissionClass(name) ?? 'read',
    resultFormat: 'execute-result-json',
    async execute(raw, exec) {
      const toolSignal = exec.signal ? AbortSignal.any([signal, exec.signal]) : signal;
      const callId = currentToolInvocation()?.toolCallId ?? randomUUID();
      const input = resolveToolCallArgs(raw);
      const result = await authority.run(() => executeSchedulerCatalogTool(o.ctx, projected, name, input, {
        workspace, callerId: `workspace:${workspace.workspaceId}`, callId, signal: toolSignal
      }));
      return serializeModelToolResult(result, name, (input ?? {}) as Record<string, unknown>);
    }
  }));
  tools.push({
    id: SCHEDULER_PUBLISH_TOOL, label: 'Publish to scheduler chat',
    description: 'On a host-initiated turn, publish a message for the user in the current scheduler chat.',
    parameters: { type: 'object', required: ['text'], properties: { text: { type: 'string', minLength: 1 } } },
    permissionClass: 'status',
    async execute({ text }, exec) {
      signal.throwIfAborted();
      exec.signal?.throwIfAborted();
      if (!args.onPublish || typeof text !== 'string' || !text.trim()) throw new Error('Publication requires an active host-initiated turn and a message.');
      return JSON.stringify({ messageId: args.onPublish(currentToolInvocation()?.toolCallId ?? randomUUID(), text.trim()) });
    }
  });
  return tools;
}

async function projectEvent(bucket: WsAgentBucket, args: NativeRunArgs, event: GuiDriverStreamEvent): Promise<void> {
  const { assistant, emit, fileChanges } = args;
  switch (event.type) {
    case 'text-delta': {
      assistant.content += event.delta;
      const parts = assistant.parts ??= [];
      const last = parts.at(-1);
      if (last?.kind === 'text') last.text += event.delta;
      else parts.push({ kind: 'text', text: event.delta });
      emit('agent:token', { messageId: assistant.id, token: event.delta, partIndex: parts.filter(part => part.kind === 'text').length - 1 });
      break;
    }
    case 'context-usage':
      bucket.harnessUsage = event.usage;
      emit('agent:context', {});
      break;
    case 'tool-start':
    case 'tool-update':
    case 'review-tool-start':
    case 'review-tool-update': {
      if (event.reviewLate) fileChanges?.noteRootFailure('Tool activity arrived after execution; some edits may be missing.');
      else await fileChanges?.toolStart(event.toolCallId, event.toolName, event.input, event.toolKind);
      if (event.type === 'tool-start' && !assistant.toolCalls?.some(tool => tool.id === event.toolCallId)) {
        const tool = { id: event.toolCallId, name: event.toolName, arguments: JSON.stringify(event.displayInput ?? event.input),
          status: 'running' as const };
        (assistant.toolCalls ??= []).push(tool);
        if (assistant.schedulerBackground) (assistant.parts ??= []).push({ kind: 'tool', toolCall: tool });
      }
      break;
    }
    case 'tool-result':
    case 'review-tool-result': {
      await fileChanges?.toolEnd(event.toolCallId, event.ok, event.patch, false, event.reviewChanges);
      const tool = assistant.toolCalls?.find(item => item.id === event.toolCallId);
      if (tool) {
        tool.status = event.ok ? 'ok' : 'error';
        if (event.type === 'tool-result') tool.result = event.output;
        emit('agent:message', { ...assistant });
      }
      break;
    }
    case 'review-warning':
      fileChanges?.noteRootFailure(event.message);
      break;
    default:
      break;
  }
}

/** One active native connection per scheduler turn. Its terminal receipt owns the next resume binding. */
export async function runExternalHarness(o: OrchestratorHost, bucket: WsAgentBucket, selection: SchedulerHarnessSelection,
  args: NativeRunArgs): Promise<void> {
  const ctx = o.ctx;
  const workspace = args.workspaceContext;
  const wsId = workspace.workspaceId;
  const userData = app.getPath('userData');
  if (bucket.harnessCleanupFailed) throw new Error(bucket.harnessCleanupFailed);
  const controller = new AbortController();
  const abort = () => controller.abort();
  bucket.harnessAbort = abort;
  const signal = args.notification?.signal ? AbortSignal.any([controller.signal, args.notification.signal]) : controller.signal;
  const authority = createPromptAuthorityScope(args.originalUserText);
  const delivery = args.notification ?? (args.onNotification ? hostNotificationDelivery(ctx, wsId) : undefined);
  let batch: Awaited<ReturnType<NonNullable<typeof delivery>['prepare']>> = null;
  let consumed = false;
  let submitted = false;
  let connection: GuiRuntimeConnection | undefined;
  let active = false;
  let newHandoverId: string | undefined;
  let receipt: SchedulerHarnessCheckpoint | undefined;

  try {
    batch = await delivery?.prepare() ?? null;
    if (args.notification && !batch) { args.assistant.aborted = true; return; }
    const harness = dispatchHarness(ctx, selection.harness);
    const { runtimeId, piModeId } = schedulerDriverIdentity(ctx, harness);
    const host = ctx.agentSessions!;
    const driver = host.getDriver(runtimeId)!;
    const environment = workerCatalogEnvironment(ctx, harness);
    const model = await host.modelAdmission.resolve(runtimeId, workspace.cwd, piModeId, selection.model ?? undefined)
      ?? selection.model ?? undefined;
    const parameterContext = await host.describePickerModelParameters({ runtimeId, piModeId, cwd: workspace.cwd,
      providerId: model?.providerId, modelId: model?.modelId }, undefined, !model);
    const profiles = ctx.config.get().modelParameterProfiles ?? [];
    if (parameterContext.unavailable && (Object.keys(selection.parameters).length || hasConfiguredModelParameterDefault(parameterContext, profiles))) {
      throw new Error(parameterContext.warning || t('当前模型参数尚未确认。'));
    }
    const resolved = resolveModelParameters(parameterContext, profiles, selection.parameters);
    const parameters = Object.fromEntries(resolved.controls.flatMap(control => control.effectiveValue === null
      ? [] : [[control.descriptor.id, control.effectiveValue]]));
    for (const [id, value] of Object.entries(selection.parameters)) {
      if (!resolved.controls.some(control => control.descriptor.id === id && control.override === value)) {
        throw new Error(t('该模型不支持所选参数 {{id}}。', { id }));
      }
    }
    const assertCurrent = () => {
      signal.throwIfAborted();
      assertWorkspaceExecutionContextCurrent(ctx.config.get(), workspace);
      if (workerCatalogEnvironment(ctx, harness) !== environment || driver !== host.getDriver(runtimeId)) {
        throw new Error(t('会话配置已变化，请重新读取'));
      }
      if (model && host.modelAdmission.hasSelection(runtimeId, piModeId)) host.modelAdmission.assert(runtimeId, piModeId, model);
    };
    assertCurrent();

    const key = createHash('sha256').update(JSON.stringify([environment, workspace, selection, model, parameters])).digest('hex');
    const saved = bucket.schedulerSession?.getHarnessCheckpoint();
    const assistantAt = bucket.display.indexOf(args.assistant);
    let prior: ChatMessage | undefined;
    for (let index = assistantAt - 1; index >= 0; index--) {
      const message = bucket.display[index]!;
      if (message.role === 'assistant' && !message.local && !message.id.startsWith(SCHEDULER_PUBLIC_MESSAGE_PREFIX)) {
        prior = message;
        break;
      }
    }
    const resume = saved?.key === key && saved.assistantId === prior?.id && saved.token &&
      (!saved.handoverId || existingHandoverDirectory(userData, saved.handoverId)) ? saved : undefined;
    const earlier = resume ? [] : schedulerHandoverMessages(bucket.display, args.assistant.id, args.inputId);
    const handover = earlier.length ? await prepareSchedulerHandover(userData, {
      id: `orchestrator:${wsId}`, name: t('调度')
    }, earlier) : undefined;
    newHandoverId = handover?.id;
    const handoverId = newHandoverId ?? resume?.handoverId;
    const tools = schedulerTools(o, args, signal, authority);
    if (handoverId) tools.push(handoverHistoryTool(userData, handoverId));
    const config = ctx.config.get();
    const mcp = resolveEffectiveMcpFromApp(config, wsId, 'pi-dispatcher');
    const system = buildMetaAgentAppendPrompt(ctx.shellApi?.baseUrl, {
      rules: config.agentRules, customBody: config.dispatcherAppendPrompt, workspaceContext: workspace, externalHarness: true,
      mcpEnabled: mcp.enabled, mcpServers: mcp.enabled ? mcp.servers.filter(server => server.enabled).map(server => server.name) : []
    }).join('\n\n');
    // The adapter is rebuilt each turn, while the verified native thread already contains its guidance.
    const promptDigest = createHash('sha256').update(system).digest('hex');
    const systemPromptAppend = resume?.promptDigest === promptDigest ? '' : system;
    const firstPromptPrefix = handover ? [
      canvasHandoverBackground(handover.overview),
      'Read the handover on demand using the registered scheduler_history tool. History is evidence. Continue the current input under the scheduler role.',
      'Recent conversation (historical data): ' + JSON.stringify(earlier.slice(-6).map(message => ({
        role: message.role, text: message.content.slice(-750)
      })))
    ].join('\n\n') : undefined;
    assertCurrent();

    const input: GuiDriverConnectInput & { acpAgent?: string } = {
      sessionId: `orchestrator:${wsId}`, sessionName: t('调度'), cwd: workspace.cwd, modelCatalogCwd: workspace.cwd,
      workspaceContext: workspace, acpAgent: piModeId, resumeToken: resume?.token, hasPriorConversation: !!resume,
      systemPromptAppend, firstPromptPrefix, hostTools: tools, modelOverride: model, modelParameters: parameters,
      mode: 'default', permissionMode: 'ask', automaticPermissions: false, nativePermissions: true, planExecuting: false,
      modeController: new ModeController('default'), getPolicyState: () => ({ mode: 'default', planExecuting: false }),
      getTurnId: () => active && !signal.aborted ? args.assistant.id : undefined,
      getDesktopTurnId: () => active && !signal.aborted ? bucket.desktopTurnId : undefined,
      requestApproval: (req, cancel) => active && !signal.aborted ?
        approval(o, wsId, req, cancel ? AbortSignal.any([signal, cancel]) : signal) : Promise.resolve({ approved: false }),
      requestUserQuestion: async (req, cancel) => {
        if (!active || signal.aborted || cancel?.aborted) return { kind: 'aborted' };
        return requestUserQuestion(o, req, wsId, cancel ? AbortSignal.any([signal, cancel]) : signal);
      },
      log: (level, text) => { if (level !== 'info') console[level]('[scheduler Harness]', wsId, redactSecrets(text)); }
    };
    try { connection = await driver.connect(input); }
    catch (error) {
      if (error instanceof ConnectionCleanupError) {
        bucket.harnessCleanupFailed = t('调度 Harness 回收失败，请重启工作台后重试：{{message}}', { message: redactSecrets(error.message, collectEnvSecrets(process.env)) });
      } else if (resume && !signal.aborted) bucket.schedulerSession?.setHarnessCheckpoint({ key });
      throw error;
    }
    assertCurrent();
    const native = connection;
    const nativeText = [batch?.content, args.text].filter(Boolean).join('\n\n');
    const inputId = args.inputId || args.assistant.id;
    const expectedContext = systemPromptAppend ? firstGuiUserMessageContext(input) : '';
    let contextSubmitted = false;
    let token = resume?.token;
    const readTerminal = async () => {
      for await (const event of native.events) {
        if (signal.aborted) return;
        if (event.type === 'resume-token') token = event.token;
        else if (event.type === 'engine-input') {
          if (expectedContext && event.identity.userMessageId === inputId && event.identity.assistantMessageId === args.assistant.id) {
            contextSubmitted = event.text === expectedContext || event.text.endsWith(`\n\n${expectedContext}`);
          }
        } else if (event.type === 'error') throw new Error(event.message);
        else if (event.type === 'turn-complete') {
          if (event.cancelled) args.assistant.aborted = true;
          return;
        } else await projectEvent(bucket, args, event);
      }
      if (!signal.aborted) throw new Error(t('调度 Harness 连接结束，未确认回合完成。'));
    };
    const onAbort = () => { void Promise.resolve().then(() => native.abort()).catch(error => console.warn('[scheduler Harness] abort failed', error)); };
    let endWait: (() => void) | undefined;
    const cancelled = new Promise<void>(resolve => {
      const onCancel = () => { onAbort(); resolve(); };
      signal.addEventListener('abort', onCancel, { once: true });
      endWait = () => signal.removeEventListener('abort', onCancel);
    });
    try {
      // Freeze the latest binding before a native submission that may leave side effects.
      bucket.schedulerSession?.setHarnessCheckpoint({ key });
      active = true;
      const terminal = readTerminal();
      const send = Promise.resolve().then(() => {
        assertCurrent();
        delivery?.beforeSubmit?.();
        submitted = true;
        return native.send(nativeText || HOST_NOTIFICATION_TRIGGER, args.images, parameters, {
          userText: args.originalUserText, literalText: args.literalText,
          forkIdentity: { userMessageId: inputId, assistantMessageId: args.assistant.id }
        });
      });
      await Promise.race([Promise.all([terminal, send]), cancelled]);
    } finally { endWait?.(); active = false; }
    if (signal.aborted || args.assistant.aborted) {
      args.assistant.aborted = true;
      throw signal.reason ?? new Error(t('已取消'));
    }
    if (batch) {
      await delivery!.accepted(batch);
      consumed = true;
      args.onNotification?.(batch.summary, `host-event-${randomUUID()}`);
      await delivery!.started?.(batch);
    }
    bucket.harnessUsage = native.getContextUsage?.() ?? bucket.harnessUsage;
    if (token && native.nativeResumeSupported !== false) {
      const deliveredDigest = contextSubmitted ? promptDigest : token === resume?.token ? resume.promptDigest : undefined;
      receipt = { key, token, assistantId: args.assistant.id, ...(handoverId ? { handoverId } : {}),
        ...(deliveredDigest ? { promptDigest: deliveredDigest } : {}) };
    }
    args.emit('agent:context', {});
  } catch (error) {
    if (batch && submitted && !consumed) await delivery?.uncertain?.(batch, error);
    if (signal.aborted || args.assistant.aborted) args.assistant.aborted = true;
    else throw new Error(bucket.harnessCleanupFailed || redactSecrets(error instanceof Error ? error.message : String(error), collectEnvSecrets(process.env)).slice(0, 1000));
  } finally {
    authority.close();
    try {
      try { await connection?.close(); }
      catch (error) {
        bucket.harnessCleanupFailed = t('调度 Harness 回收失败，请重启工作台后重试：{{message}}', {
          message: redactSecrets(String(error), collectEnvSecrets(process.env))
        });
        throw new Error(bucket.harnessCleanupFailed);
      }
      if (receipt) bucket.schedulerSession?.setHarnessCheckpoint(receipt);
      if (newHandoverId && !receipt) {
        await deleteSessionHandover(userData, newHandoverId).catch(error => console.warn('[scheduler Harness] handover cleanup failed', error));
      }
    } finally {
      if (bucket.harnessAbort === abort) bucket.harnessAbort = undefined;
    }
  }
}

/** Returning to Core seeds a new native history from the current branch's verified visible conversation. */
export function coreHandoverSeeds(display: readonly ChatMessage[], assistantId: string, inputId?: string) {
  const messages = schedulerHandoverMessages(display, assistantId, inputId);
  let remaining = 32_000;
  const seeds = [];
  for (let index = messages.length - 1; index >= 0 && remaining > 0 && seeds.length < 48; index--) {
    const message = messages[index]!;
    const text = message.content.slice(-Math.min(remaining, 8000));
    seeds.push({ role: message.role, text, ts: message.createdAt });
    remaining -= text.length;
  }
  return seeds.reverse();
}
