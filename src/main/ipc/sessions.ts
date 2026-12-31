import { runAsHuman } from '../agent/agentScope';
import { desktopTurnGrants } from '../desktop/turnGrant';
import { sendSessionMail, storeSessionRecoveryBrief } from '../messages/assignment';
import { prepareComposerObjectReferences } from '../tasks/composerObjectReferences';
import { isolationRecommendation } from '../sessions/isolationPolicy';
import { app, ipcMain, Notification } from 'electron';
import { handle, ipcCaller, isDesktopMainFrame } from './handle';
import type { AppContext } from '../context';
import { t } from '../../shared/i18n';
import { listShellProfilesAsync } from '../shell/profiles';
import { pickBgShellProfile } from '../shell/bgLaunch';
import type { ShellEnvInfo } from '../../shared/types';
import { detectGitBashPath, getManualGitBashPath } from '../shell/profiles';
import { openExternalUrl, openSystemPath, revealPath } from '../shell/reveal';
import { statPaths } from '../shell/pathStat';
import { delegateTask, recommendIsolate } from '../tasks/delegate';
import { admitDelegate, cancelDelegateRequest, listDelegationReceipts, observeQueuedDelegate } from '../tasks/delegateQueue';
import { sessionsHost } from '../capabilities/hosts/sessions';
import { readWorkerDeliveryReport } from '../tasks/workerDelivery';
import { versionedDelivery } from '../../shared/workerDelivery';
import type { DeliveryPreviewRequest, SessionReviewRequest } from '../../shared/deliveryReview';
import { readMailBodyForDisplay } from '../messages/read';
import type { MailBodyRef } from '../../shared/mailActivity';
import type { SessionMessageIpcResult, TerminalRestartIntent } from '../../shared/types';
import fs from 'node:fs';
import path from 'node:path';
import { nativeImage } from 'electron';
import { createCliComposerSubmitter } from '../pty/composerSubmit';
import { snapshotTaskAttachments } from '../attachments/taskDraft';
import { attachmentDir, clearAttachments, prepareAttachments } from '../attachments/service';
import type { ChatImageAttachment } from '../../shared/types';
import { beginHandoverSubmission, finishHandoverSubmission } from '../handover/documents';
import { canvasHandoverTask } from '../../shared/canvasHandover';
import { localizeSessionUserOperation } from '../sessions/userErrors';
import { localizeMailboxUserText } from '../../shared/mailboxUserErrors';
import { openForUserAction } from '../agentSession/host/lifecycle';
import { isChatRuntimeId } from '../../shared/agentRuntimeCapabilities';
import { errorMessage } from '../../shared/errors';
import { WorktreeDiskSpaceError } from '../git/worktreeDiskSpace';
import type { WorktreeDiskSpaceFailure } from '../../shared/worktreeStoragePolicy';

function runSessionCreation<T>(channel: string, reportDiskSpace: boolean | undefined, operation: () => Promise<T>): Promise<T | WorktreeDiskSpaceFailure> {
  return localizeSessionUserOperation(async (): Promise<T | WorktreeDiskSpaceFailure> => {
    try {
      return await operation();
    } catch (error) {
      if (reportDiskSpace !== true || !(error instanceof WorktreeDiskSpaceError)) throw error;
      console.error(`[ipc] ${channel} failed:`, error);
      return { ok: false, reason: 'worktree-disk-space', ...error.diskSpace };
    }
  });
}

export function registerSessionIpc(ctx: AppContext): void {
  const extensionLaunchMeta = (source: import('../../shared/boardTodo').ExtensionTaskSource, workspaceId?: string, rootId?: string, runtime?: string) => {
    if (!ctx.extensionSystem) throw new Error(t('扩展宿主尚未就绪'));
    return ctx.extensionSystem.extensionHost.taskLaunchMeta(source, workspaceId, rootId, runtime);
  };
  handle('sessions:setConfigurePermissions', async (_event, sessionId: string, enabled: boolean) => {
    if (typeof sessionId !== 'string' || typeof enabled !== 'boolean') return { ok: false, error: 'Invalid permission configuration.' };
    const host = ctx.agentSessions;
    if (!host) return { ok: false, error: t('GUI 会话宿主未就绪') };
    try {
      const session = ctx.sessions.get(sessionId);
      if (session?.deviceExecution) return { ok: false, error: t('请在远程工作区调整此任务的模型和权限。') };
      if (isChatRuntimeId(session?.runtime ?? '')) openForUserAction(host, sessionId);
    } catch (error) { return { ok: false, error: errorMessage(error) }; }
    return host.setConfigurePermissions(sessionId, enabled);
  });
  handle('sessions:list', () => ({
    sessions: ctx.sessions.list(),
    activeId: ctx.sessions.activeId,
    boardQueues: ctx.sessions.boardQueues?.() ?? [],
    schedulerByWs: ctx.schedulerStatus.list()
  }));
  handle(
    'sessions:create',
    (
      _e,
      opts: {
        extensionSource?: import('../../shared/boardTodo').ExtensionTaskSource;
        activate?: boolean;
        name?: string;
        runtime?: string;
        cliLaunchOptions?: import('../../shared/cliLaunchOptions').CliLaunchOptions;
        cwd?: string;
        workspaceId?: string;
        rootId?: string;
        rootsRevision?: number;
        shellProfileId?: string;
        isolate?: boolean;
        isolationGroups?: import('../../shared/types').WorkspaceWorktreeGroupSelection[];
        /** GUI（chat surface）会话初始态；仅 chat runtime 生效 */
        guiMode?: import('../../shared/types').GuiWorkerMode;
        configurePermissions?: boolean;
        nativeConfig?: import('../../shared/nativeSessionConfig').NativeConfigIntent;
        piModeId?: string;
        model?: { providerId: string; modelId: string };
        thinking?: 'off' | 'low' | 'medium' | 'high' | 'max';
        /** 预检逃生门：true=跳过 runtime 可用性预检强创 */
        force?: boolean;
        reportWorktreeDiskSpace?: boolean;
      }
    ) => {
      const {
        name,
        runtime,
        cliLaunchOptions,
        configurePermissions,
        cwd,
        workspaceId,
        rootId,
        rootsRevision,
        shellProfileId,
        isolate,
        isolationGroups,
        guiMode,
        nativeConfig,
        piModeId,
        model,
        thinking,
        force
      } = opts ?? {};
      return runSessionCreation('sessions:create', opts?.reportWorktreeDiskSpace, async () => ctx.sessions.createTerminal({
        ...(opts?.extensionSource ? { meta: await extensionLaunchMeta(opts.extensionSource, workspaceId, rootId, runtime) } : {}),
        activate: opts?.activate,
        name,
        runtime,
        cwd,
        cliLaunchOptions,
        configurePermissions,
        workspaceId,
        rootId,
        rootsRevision,
        shellProfileId,
        isolate,
        isolationGroups,
        ...(force === true ? { force: true } : {}),
        ...(guiMode || nativeConfig || piModeId || model || thinking
          ? {
              inheritMeta: {
                ...(guiMode ? { guiMode } : {}),
                ...(nativeConfig ? { nativeConfig } : {}),
                ...(piModeId?.trim() ? { piModeId: piModeId.trim() } : {}),
                ...(model?.providerId && model?.modelId
                  ? { modelOverride: { providerId: model.providerId, modelId: model.modelId } }
                  : {}),
                ...(thinking ? { thinkingLevel: thinking } : {})
              }
            }
          : {})
      }));
    }
  );
  handle('sessions:discardWorktree', (_e, sessionId: string) =>
    ctx.sessions.discardWorktree(sessionId)
  );
  handle('sessions:previewForceRemoveUnregistered', (_e, sessionId: string, path: string) => ctx.sessions.previewForceRemoveUnregistered(sessionId, path));
  handle('sessions:forceRemoveUnregistered', (_e, sessionId: string, token: string) => ctx.sessions.forceRemoveUnregistered(sessionId, token));
  // P4：UI「＋新建任务」统一派活管线（含异步通知调度 Agent）
  handle(
    'tasks:delegate',
    (
      _e,
      input: {
        select?: boolean;
        task: string;
        runtime?: string;
        cliLaunchOptions?: import('../../shared/cliLaunchOptions').CliLaunchOptions;
        workspaceId?: string;
        rootId?: string;
        rootsRevision?: number;
        isolate: boolean;
        cwd?: string;
        isolationGroups?: import('../../shared/types').WorkspaceWorktreeGroupSelection[];
        name?: string;
        /** GUI（chat surface）会话初始态；仅 chat runtime 生效 */
        guiMode?: import('../../shared/types').GuiWorkerMode;
        configurePermissions?: boolean;
        nativeConfig?: import('../../shared/nativeSessionConfig').NativeConfigIntent;
        piModeId?: string;
        model?: { providerId: string; modelId: string };
        thinking?: 'off' | 'low' | 'medium' | 'high' | 'max';
        modelParameters?: import('../../shared/modelParameters').ModelParameterValues;
        extensionSource?: import('../../shared/boardTodo').ExtensionTaskSource;
        handoverDraftId?: string;
        handoverSupplement?: string;
        attachments?: ChatImageAttachment[];
        submissionId?: string;
        previousQueueId?: string;
        reportWorktreeDiskSpace?: boolean;
      }
    ) => runSessionCreation('tasks:delegate', input?.reportWorktreeDiskSpace, async () => {
      const { task, runtime, workspaceId, rootId, rootsRevision, cwd, isolationGroups, isolate, name,
        guiMode, configurePermissions, nativeConfig, piModeId, model, thinking, modelParameters, cliLaunchOptions } = input ?? { task: '' };
      const attachments = input?.attachments?.length
        ? await snapshotTaskAttachments(input.attachments, ipcCaller(_e).id.startsWith('desktop:')) : undefined;
      const creationKey = input?.submissionId && /^[a-f0-9-]{36}$/i.test(input.submissionId)
        ? 'desktop-task:' + input.submissionId : undefined;
      if (input?.previousQueueId !== undefined && (typeof input.previousQueueId !== 'string' || !input.previousQueueId.trim() ||
          !(task?.trim() || attachments?.length))) throw new Error('A replacement needs an exact previousQueueId and a new task.');
      const firstTurn = { ...(attachments ? { attachments } : {}), ...(creationKey ? { creationKey } : {}),
        ...(input?.previousQueueId ? { previousQueueId: input.previousQueueId } : {}) };
      if (input?.handoverDraftId) {
        const id = input.handoverDraftId;
        const supplement = typeof input.handoverSupplement === 'string' ? input.handoverSupplement : '';
        // A duplicate IPC can arrive after the draft was consumed. Check its original identity first.
        return admitDelegate(ctx, { ...firstTurn, creationKey: 'canvas:' + id, task: supplement, runtime, workspaceId: workspaceId ?? '',
          rootId, rootsRevision, cwd, isolationGroups, isolate, name, select: input.select, guiMode, configurePermissions, nativeConfig, piModeId,
          model, thinking, modelParameters, cliLaunchOptions, notifyOrchestrator: true, desktopUserInstruction: true, reservedSessionId: id },
        async request => {
          const draft = beginHandoverSubmission(app.getPath('userData'), id, workspaceId ?? '');
          try {
            const result = await delegateTask(ctx, { ...request, task: canvasHandoverTask(draft.lockedTask, supplement) });
            finishHandoverSubmission(id, true);
            return result;
          } catch (error) {
            finishHandoverSubmission(id, !!ctx.sessions.get(id));
            throw error;
          }
        });
      }
      return delegateTask(ctx, { ...firstTurn, task, runtime, workspaceId, rootId, rootsRevision, cwd, isolationGroups, isolate, name,
        ...(input?.extensionSource ? { extensionMeta: await extensionLaunchMeta(input.extensionSource, workspaceId, rootId, runtime) } : {}),
        select: input?.select,
        guiMode, configurePermissions, nativeConfig, piModeId, model, thinking, modelParameters, cliLaunchOptions, notifyOrchestrator: true, desktopUserInstruction: true });
    })
  );
  // 新建任务对话框：隔离勾选框的自动推荐预填（目标仓 dirty → true）
  // Desktop and Web use the same transport permission gate. Never accept an actor ID from the payload.
  function requireQueueClient(event: Parameters<typeof ipcCaller>[0], workspaceId: string): void {
    const client = ipcCaller(event);
    if (!client.isAlive() || (client.kind !== 'desktop' && client.kind !== 'web') ||
        !ctx.config.get().workspaces.some(w => w.id === workspaceId)) throw new Error('An authorized user and an open workspace are required.');
  }
  handle('tasks:observeDelegations', (event, input: { workspaceId: string; queueId?: string }) => {
    requireQueueClient(event, input?.workspaceId);
    if (input.queueId === undefined) return { delegations: listDelegationReceipts(ctx, input.workspaceId, true) };
    if (typeof input.queueId !== 'string' || !input.queueId.trim()) throw new Error('An exact queueId is required.');
    return { delegations: [observeQueuedDelegate(ctx, input.queueId, input.workspaceId, true)] };
  });
  handle('tasks:cancelDelegation', (event, input: { workspaceId: string; queueId: string; queueRevision: number }) => {
    requireQueueClient(event, input?.workspaceId);
    if (typeof input.queueId !== 'string' || !input.queueId.trim() || 'sessionId' in input) throw new Error('An exact queueId is required.');
    return cancelDelegateRequest(ctx, input.queueId, input.queueRevision, true, input.workspaceId);
  });
  handle('sessions:recommendIsolate', (_e, workspaceId?: string) =>
    recommendIsolate(ctx, workspaceId?.trim() || ctx.resolveBubbleWorkspaceId())
  );
  // 新建任务对话框预检：隔离推荐 + 主仓 dirty（一次往返；dirty=null 表示 git 不可用未知）
  handle(
    'sessions:precheck',
    async (_e, workspaceId?: string, rootId?: string, rootsRevision?: number): Promise<{ isolate: boolean; dirty: boolean | null }> => {
      const wid = workspaceId?.trim() || ctx.resolveBubbleWorkspaceId();
      const { isolate, dirty } = await isolationRecommendation(ctx, wid, undefined, rootId, rootsRevision);
      return { isolate, dirty };
    }
  );
  handle('sessions:select', (_e, id: string) => ctx.sessions.select(id));
  handle('sessions:prepareJump', (_e, id: string) => ctx.sessions.prepareJump(id));
  handle('sessions:continueArchived', (_e, id: string) => ctx.sessions.continueArchived(id));
  handle('sessions:deselect', (_e, id: string) => ctx.sessions.deselect(id));
  handle('sessions:archivedTerminalHistory', (_e, id: string) => ctx.sessions.archivedTerminalHistory(id));
  handle('sessions:readMailBody', (_e, ref: MailBodyRef) => readMailBodyForDisplay(ref));
  handle('sessions:readWorkerDeliveryReport', (_e, sessionId: string, messageId: string) => {
    if (typeof sessionId !== 'string' || typeof messageId !== 'string') throw new Error('Invalid worker delivery report identity.');
    return readWorkerDeliveryReport(ctx, sessionId, messageId);
  });
  handle('sessions:deletePreview', (_e, id: string) => ctx.sessions.previewPermanentDeletion(id));
  handle('sessions:previewArchiveDelete', (_e, id: string, workspaceId: string) => ctx.sessions.previewArchiveDelete(id, workspaceId));
  handle('sessions:archiveAndDelete', (_e, id: string, workspaceId: string, options: import('../../shared/sessionLifecycle').SessionDeleteOptions) =>
    ctx.sessions.archiveAndDelete(id, workspaceId, options));
  handle('sessions:cleanupArchivedWorktree', (_e, id: string) => ctx.sessions.cleanupArchivedWorktree(id));
  handle('sessions:close', (_e, id: string, options?: import('../../shared/sessionLifecycle').SessionDeleteOptions) =>
    ctx.sessions.deletePermanently([id], 'human', options));
  handle('sessions:rename', (_e, id: string, name: string) => ctx.sessions.rename(id, name));
  handle('sessions:setPinned', (_e, id: string, pinned: boolean) =>
    ctx.sessions.setPinned(id, pinned)
  );
  const archiveConfirmation = (id: string, confirmed?: string[]) => {
    const active = ctx.sessions.archiveExecutionIds(id);
    if (active.some(sessionId => !Array.isArray(confirmed) || !confirmed.includes(sessionId))) return { archiveConfirmation: active };
  };
  handle('sessions:setArchived', (_e, id: string, archived: boolean, selectionHint?: import('../../shared/workspaceActiveSession').ArchiveSelectionHint, confirmed?: string[]) =>
    archived ? archiveConfirmation(id, confirmed) ?? ctx.sessions.setArchived(id, true, selectionHint) : ctx.sessions.restoreArchived(id));
  // 用户手动标记看板三档（source=user，粘性：model/llm 不得回退）
  handle('sessions:setPhase', (_e, id: string, phase: { value: string }) => {
    const value = phase?.value;
    if (value !== 'idle' && value !== 'needs_you' && value !== 'done') {
      throw new Error(t('phase 必须是 idle | needs_you | done'));
    }
    return ctx.sessions.setPhase(id, { value, source: 'user' });
  });
  handle('sessions:markProcessed', async (_e, id: string, confirmed?: string[], deliveryRef?: string) => {
    const needed = archiveConfirmation(id, confirmed);
    if (needed) return needed;
    if (!versionedDelivery(ctx.sessions.peek(id))) {
      if (deliveryRef !== undefined) throw new Error('stale_delivery');
      return ctx.sessions.markProcessed(id, { source: 'user' });
    }
    if (!ctx.workerDelivery) throw new Error('Delivery service unavailable.');
    await runAsHuman(() => ctx.workerDelivery!.decisions.review(id, { decision: 'processed', deliveryRef }, { initiatedBy: 'human', confirmed, markProcessed: true }));
    return ctx.sessions.get(id);
  });
  handle('sessions:deliveryPreview', async (_e, args: DeliveryPreviewRequest) => {
    try {
      if (!ctx.workerDelivery) throw new Error('Delivery service unavailable.');
      return await runAsHuman(() => ctx.workerDelivery!.decisions.preview(args.sessionId, args.deliveryRef, 'human'));
    } catch (error) { return { ok: false as const, error: errorMessage(error) }; }
  });
  handle(
    'sessions:review',
    async (
      _e,
      args: SessionReviewRequest
    ) => {
      return runAsHuman(() => sessionsHost['sessions.review'](ctx, args, { initiatedBy: 'human' }));
    }
  );
  handle(
    'sessions:completeAndArchive',
    (
      _e,
      args: { sessionIds: string[]; workspaceId?: string; deliveryRefs?: Record<string, string> }
    ) => runAsHuman(async () => sessionsHost['sessions.completeAndArchive'](ctx, args, { initiatedBy: 'human' }))
  );
  handle('sessions:respawn', (_e, id: string, intent?: TerminalRestartIntent) => {
    if (intent !== undefined && intent !== 'resume' && intent !== 'new') throw new Error(t('无效的终端启动操作'));
    return ctx.sessions.respawn(id, intent);
  });
  handle('sessions:resumeInterrupted', async (_e, sessionId: string) => {
    const r = await ctx.sessions.resumeInterrupted(String(sessionId ?? '').trim());
    const delivery = await storeSessionRecoveryBrief(ctx, r.session.id, r.brief);
    return { ...r, session: ctx.sessions.get(r.session.id) ?? r.session, ...delivery };
  });
  // T1.7：Git 页 diff 评论回注。统一先存信，由邮箱唤醒层提醒读信。
  handle('sessions:sendMessage', async (_event, args: { sessionId: string; text: string; idempotencyKey?: string }): Promise<SessionMessageIpcResult> => {
    try {
      const sessionId = String(args?.sessionId ?? '').trim();
      const input = String(args?.text ?? '');
      const text = input.includes('[@object:')
        ? await prepareComposerObjectReferences(ctx, ctx.sessions.get(sessionId)?.workspaceId ?? '', input, sessionId)
        : input;
      const mail = await sendSessionMail(ctx, { sessionId, text, from: 'human', idempotencyKey: args?.idempotencyKey });
      return {
        ok: true, ...mail,
        ...(mail.semanticError ? { semanticError: localizeMailboxUserText(mail.semanticError) } : {})
      };
    } catch (error) {
      const message = (error as Error).message;
      return { ok: false, message: typeof message === 'string' ? localizeMailboxUserText(message) : message };
    }
  });
  handle('shell:listProfiles', () => listShellProfilesAsync());
  // 设置页与后台任务共用选档逻辑，Git Bash 路径仅在 Windows 上检查。
  handle('shell:getInfo', async (): Promise<ShellEnvInfo> => {
    const isWindows = process.platform === 'win32';
    const manual = isWindows ? getManualGitBashPath() ?? '' : '';
    const profiles = await listShellProfilesAsync();
    const bgShellMode = ctx.config.get().shell?.bgShellMode ?? 'auto';
    return {
      platform: process.platform,
      profiles,
      gitBashPath: isWindows ? detectGitBashPath() : null,
      manualGitBashPath: manual,
      manualGitBashPathExists: manual ? fs.existsSync(manual) : false,
      bgShellMode,
      bgShellProfile: pickBgShellProfile(profiles, bgShellMode)
    };
  });
  handle('shell:openExternal', (_e, url: string) => openExternalUrl(String(url ?? '')));
  handle('shell:openPath', (_e, absPath: string) => openSystemPath(String(absPath ?? '')));
  handle('shell:revealPath', (_e, absPath: string) => revealPath(String(absPath ?? '')));
  handle('shell:statPaths', (_e, absPaths: string[]) =>
    statPaths(Array.isArray(absPaths) ? absPaths.map((p) => String(p ?? '')) : [])
  );
  ipcMain.on('shell:startPathDrag', (event, absPath: string | string[]) => {
    try {
      // 多选拖出：startDrag 的 file 接受路径数组（单路径保持原样，行为不变）
      const raw = Array.isArray(absPath) ? absPath : [absPath];
      const files = raw
        .map((p) => path.resolve(String(p ?? '')))
        .filter((p) => p && fs.existsSync(p));
      if (files.length === 0) return;
      // 多路径走 files 字段（Electron 以 files 覆盖 file）；icon 须非空（macOS）
      event.sender.startDrag({
        file: files[0]!,
        files: files.length > 1 ? files : undefined,
        icon: nativeImage.createEmpty()
      });
    } catch (err) {
      console.error('[shell:startPathDrag]', err);
    }
  });

  // 只读调试口（e2e 用它验证去重/同键条目）；应用内通知面板已移除，无清空入口
  handle('notify:list', (_e, workspaceId: string) =>
    ctx.notify.list(workspaceId?.trim() || ctx.config.get().activeWorkspaceId)
  );
  // 系统通知能力只读探测（notification F-01 应用内兜底）：设置页「通知」节据此提示
  // 「本机无系统通知能力」——needs_you 在此环境依赖左栏胶囊与看板列。
  handle('notify:capability', () => Notification.isSupported());
  // 输入区（composer）失败/被拒提示：输入框上方 hint 条已按用户要求移除，成功确认不再
  // 提示；失败不静默（工作区规约）→ 系统桌面 toast（docs/features/notification-system.md）。
  // sessionId 用 notify: 合成前缀：点击只切工作区，不 sessions.select。
  handle('notify:toast', (_e, input?: { text?: string; workspaceId?: string; label?: string }) => {
    const text = String(input?.text ?? '').trim();
    const workspaceId = String(input?.workspaceId ?? '').trim() || ctx.config.get().activeWorkspaceId;
    if (!text || !workspaceId) return { ok: false };
    ctx.notify.push({
      workspaceId,
      sessionId: `notify:composer:${workspaceId}`,
      sessionName: t('输入区'),
      label: String(input?.label ?? '').trim() || undefined,
      text,
      toast: true
    });
    return { ok: true };
  });

  ipcMain.on('pty:input', (_e, sessionId: string, data: string) => {
    // 注意：此通道含 xterm 自动应答（DA1 等设备查询响应），不能当用户输入
    const written = ctx.pty.write(sessionId, data);
    const session = ctx.sessions.get(sessionId);
    if (written && !data.startsWith('\x1b[200~') && (data.endsWith('\r') || data === '\n')) {
      if (!data.startsWith('\x1b')) desktopTurnGrants.nextUserMessage(sessionId);
      ctx.sessions.clearCliSuggestedReplies(sessionId);
    }
    // 只认提交输入，忽略方向键/鼠标等终端控制序列；不保存输入内容。
    if (session && /[\r\n]/.test(data)) ctx.usage.recordSessionActivity(session.id, {
      name: session.name || session.id, runtime: session.runtime || 'shell', workspaceId: session.workspaceId || '' });
  });
  const submitCliComposer = createCliComposerSubmitter(ctx, async (sessionId, text, attachments) => {
    const prepared = await prepareAttachments({ userData: app.getPath('userData'), scope: `cli:${sessionId}`,
      text, attachments, supportsImages: false, tools: ctx.config.get().attachmentTools,
      processing: ctx.config.get().attachmentProcessing,
      workerFile: path.join(app.getAppPath(), 'out/main/attachments/worker.mjs') });
    return prepared.text;
  });
  ctx.sessions.onSessionRemoved(session => {
    if (session.type !== 'terminal' || ctx.sessions.isChatRuntime(session.runtime)) return;
    void ctx.shellApi?.questions.remove(session.id).catch(error => console.error('[PTY question] history removal failed', error));
    const scope = `cli:${session.id}`, userData = app.getPath('userData');
    try { clearAttachments(userData, scope); }
    catch (error) {
      ctx.notify.push({ workspaceId: session.workspaceId || 'app', sessionId: session.id, sessionName: session.name,
        kind: 'error', toast: true, text: t('会话附件清理失败，请检查 {{path}}：{{error}}',
          { path: attachmentDir(userData, scope), error: String(error) }) });
    }
  });
  handle('pty:submitComposer', (event, sessionId: string, text: string, attachments?: ChatImageAttachment[]) => {
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.some(item => !item ||
        typeof item.id !== 'string' || typeof item.data !== 'string' || typeof item.mimeType !== 'string' ||
        item.sourcePath !== undefined && (typeof item.sourcePath !== 'string' || !path.isAbsolute(item.sourcePath)))))
      return { ok: false, error: t('附件数据无效，请重新添加') };
    if (attachments?.some(item => item?.sourcePath) && !ipcCaller(event).id.startsWith('desktop:'))
      return { ok: false, error: t('远程附件不能引用宿主本地路径，请重新选择文件') };
    return submitCliComposer(sessionId, text, attachments);
  });
  handle('pty:hostQuestions', (_event, sessionId: string) => {
    const session = ctx.sessions.peek(sessionId);
    return session?.type === 'terminal' && !ctx.sessions.isChatRuntime(session.runtime)
      ? ctx.shellApi?.questions.list(sessionId) ?? [] : [];
  });
  handle('pty:answerHostQuestion', (_event, sessionId: string, questionId: string, action: 'answer' | 'abort',
    answers?: NonNullable<import('../../shared/types').ChatUserQuestionView['answers']>) => ({
    ok: (action === 'answer' || action === 'abort') &&
      ctx.shellApi?.questions.respond(sessionId, questionId, action, answers, isDesktopMainFrame(_event)) === true
  }));
  ipcMain.on('sessions:touch-used', (_e, sessionId: string) => {
    ctx.sessions.touchUsed(sessionId);
  });
  ipcMain.on('pty:resize', (_e, sessionId: string, cols: number, rows: number) => {
    ctx.pty.resize(sessionId, cols, rows);
  });
  handle('pty:getBuffer', (_e, sessionId: string) => ctx.pty.getBuffer(sessionId));
  handle('pty:getSnapshot', (_e, sessionId: string) => ctx.pty.getBufferSnapshot(sessionId));
}
