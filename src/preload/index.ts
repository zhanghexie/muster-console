import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AgentAppDefinition, AppCall, AppCallResult, AppConnection, AppConnectionInput, AppFeishuChatPage,
  AppFeishuStatus, AppImageAsset, AppLibraryItem, AppQuery, AppSnapshot
} from '../shared/agentApps';
import type { PrApi } from '../shared/githubPr';
import type { GitOperationScope, GitScopedOperations } from '../shared/gitOperations';
import type { CapabilityManagementAPI } from '../shared/capabilityManagementApi';
import type { CapabilityTargetId } from '../shared/capabilityManagement';
import type {
  WorkerRoutingFollowGlobalInput, WorkerRoutingReadInput, WorkerRoutingResetCooldownInput,
  WorkerRoutingSaveInput, WorkerRoutingScope, WorkerRoutingSettings, WorkerRoutingTierSummary,
  WorkerTargetConfig, WorkerTargetReference
} from '../shared/workerRouting';
import type { UiWidgetSnapshot, UiWidgetStatePatch, UiWidgetReceipt, UiWidgetAction, UiWidgetActionResult } from '../shared/uiWidgetProtocol';
import type {
  AgentMode, AgentRuntimeDetail, AgentRuntimeEntry, AgentSessionSummary, AgentSkillInfo, AppConfig,
  CapabilitiesView, CapabilityCatalogInfo, ChatImageAttachment, ChatMessage, ChatUserQuestionView, FsDirEntry,
  FsListPathsOptions, FsReadResult, FsSearchHit, FsSearchTextOptions, FsStatResult, FsWriteResult,
  GitActionResult, GitAddRepoResult, GitAdoptHunkKey, GitAdoptHunksResult, GitAdoptPreviewResult,
  GitBranchList, GitCheckoutRequest, GitCommitDiffResult, GitCommitFilesResult, GitDiffResult, GitDiscardMode,
  GitLogPage, GitPublishBranchRequest, GitRepoListResult, GitRepoLocationListResult, GitRepoStatus,
  GitRepoSummary, GitWorktreeAddResult, GitWorktreeInfo, GuiThinkingLevel, GuiWorkerMode, LlmApiProtocol,
  LlmTestResult, RegisterRuntimeManifestArgs, RuntimeMutationResult, SandboxInfo, SessionMessageIpcResult,
  SessionMeta, ShellEnvInfo, ShellProfile, TaskDelegateResult, TaskRun, TerminalRestartIntent,
  TextToolRunRequest, TextToolRunResult, UpdateRuntimeArgs, WorkspaceFileEntry, WorkspaceFileRef,
  WorkspaceInfo, WorkspaceListedFile, WorkspaceNotifyItem, WorkspaceOpenOptions, WorkspaceQueryOptions,
  WorkspaceQueryResult, WorkspaceSearchHit, WorkspaceSwitchResult, WorkspaceUpdateOptions,
  WorkspaceWorktreeGroupSelection
} from '../shared/types';
import type {
  WorkspaceFileConfig,
  WorkspaceFileGetResult,
  WorkspaceFilePatchResult
} from '../shared/metaAgent';
// X4-F06（reliability/X4-IPC面完整性）：memory 域死暴露清理——memory:get/saveEntry/
// forget/restore 与 memoryCenter 15 个无注册且死树独占的方法已删；保留 6 个已注册
// 通道 + log/recycle/events/stagingList（MemoryOverview 活调用，归 X4-F01/D10 裁定）
import type {
  MemoryCenterBadgeResult,
  MemoryCenterEventsOptions,
  MemoryCenterEventsResult,
  MemoryCenterIntentMutateResult,
  MemoryCenterIntentsResult,
  MemoryCenterLogResult,
  MemoryCenterRecycleResult,
  MemoryCenterStagingResult
} from '../shared/memoryCenterIpc';
import { abortPayload, planActionPayload, recallAbortedPayload, sessionPayloads } from '../shared/agentSessionIpc';
import { extensionPackagePayload, extensionRefreshFlag, invokeChannels, preflightPayload, turnDiffPayload } from '../shared/ipcRequests';
import { createIpcEventSubscriber } from './ipcEventSubscriber';
import { IPC_EVENT_CHANNELS, type IpcEventChannel, type IpcEventMap } from '../shared/ipcEvents';
import type { ThemeListView, WorkbenchTheme } from '../shared/theme';
import type { RuntimePreflightReply } from '../shared/runtimePreflight';
import type { BootResult } from '../shared/boot';
import type { ConfirmCancelledBy } from '../shared/confirmDialog';
import type { BrowserTabInfo, BrowserTabsPayload, BrowserFocusAck, BrowserPanelReplayRequest, BrowserWheelPayload } from '../shared/browser';

import type { BoardTodo, BoardTodoInput, ExtensionTaskSource } from '../shared/boardTodo';
import type { BookmarkChange, WorkspaceBookmarksResult } from '../shared/bookmarks';
import type { ChatSearchHit, ChatSearchOutcome } from '../shared/chatSearch';
import type { ChatHistoryPage, SendNowResult, SessionHarnessModelExpected } from '../shared/chatSurface';
import type {
  DesktopAppRevealResult, DesktopPermissionRequestResult, DesktopSettingsOpenResult, DesktopSetupPermission,
  DesktopSetupStatus
} from '../shared/desktopSetup';
import type { ExpertFriendDetails, ExpertFriendProfileInput, ExpertFriendSummary } from '../shared/expertFriends';
import type {
  ExtensionManagementSnapshot, ExtensionNavigationSnapshot, ExtensionToolbarItem, ExtensionToolbarRunResult,
  ExtensionTransactionPreserveResult
} from '../shared/extension';
import type {
  ExtensionCenterInstallResult, ExtensionCenterListing, ExtensionCenterUninstallResult
} from '../shared/extensionCenter';
import type {
  FeedbackDraft, FeedbackMatch, FeedbackReview, FeedbackSnapshot, ManualFeedbackInput, ManualFeedbackResult
} from '../shared/feedback';
import type {
  GuiInjectionDetailRef, GuiInjectionDetailsResult, GuiMetadataKind, GuiMetadataTimelineResult
} from '../shared/guiHistoryMetadata';
import type { GuiWorkerForkResult, GuiWorkerHistoryPage, GuiWorkerSendResult } from '../shared/guiWorker';
import type {
  HarnessModelGroup, HarnessPickerAvailability, HarnessPickerRequest, HarnessPickerResult,
  SetDispatchModelConfigurationOptions, SetModelConfigurationInput, SetModelConfigurationResult
} from '../shared/harnessPicker';
import type {
  KnowledgeApi, KnowledgeEvidenceView, KnowledgeGovernanceReceipt, KnowledgeHistorySource, KnowledgeHit,
  KnowledgeListQuery, KnowledgeMaintenanceInput, KnowledgeMaintenanceResult, KnowledgeQuery, KnowledgeRecord,
  KnowledgeSnapshot, KnowledgeWriteResult
} from '../shared/knowledge';
import type { LocalStorageCleanupJob, LocalStorageSelection, LocalStorageSnapshot } from '../shared/localStorage';
import type { MemoryCuratorQueuePage, MemoryCuratorQueueQuery, MemoryCuratorSnapshot } from '../shared/memoryCurator';
import type {
  MobilePairingInvite, MobileRemoteResult, MobileRemoteStatus, MobileRendezvousChange
} from '../shared/mobileRemoteAccess';
import type {
  ModelParameterContext, ModelParameterProfile, ModelParameterSnapshot, ModelParameterValues
} from '../shared/modelParameters';
import type { ModelRequestExportResult, ModelRequestRow, RequestCompression } from '../shared/modelRequest';
import type { NativeConfigChange, NativeConfigIntent, NativeConfigSnapshot } from '../shared/nativeSessionConfig';
import type {
  PanelAxisFocusResponse, PanelCenterCloseResponse, PanelCenterFocusResponse, PanelCloseResponse,
  PanelFocusResponse, PanelOpenResponse, PanelRightLayoutResponse, PanelSnapshotResponse, PanelSplitResponse
} from '../shared/panelState';
import type {
  ProcessMonitorCpuStartResult, ProcessMonitorProfileResult, ProcessMonitorSnapshot
} from '../shared/processMonitor';
import type { RuntimeNpmRequest, RuntimeNpmSnapshot } from '../shared/runtimeNpmTools';
import type { SessionDeleteOptions, SessionDeletePreview } from '../shared/sessionLifecycle';
import type { SessionReminder, SessionReminderSnapshot, SessionReminderTarget } from '../shared/sessionReminders';
import type { TurnChangeOwner, TurnChangeTarget, TurnRevertResult, TurnReviewEntry } from '../shared/turnChanges';
import type { UpdateChannel, UpdaterStatus } from '../shared/updater';
import type { UsageLlmCall, UsageSummary, UsageSummaryQuery } from '../shared/usageStats';
import type { WebAccessStatusInfo } from '../shared/webAccess';
import type { SshConnectInput, SshConnectReply, SshDiscoverInput, SshDiscoverReply, SshHostingStatus, SshKeyReply, SshListReply, SshReply } from '../shared/sshWorkspace';
import type {
  WorkflowDefinitionDetails, WorkflowDefinitionUpdate, WorkflowNavigation, WorkflowOverview,
  WorkflowRunDetailsResult
} from '../shared/workflow';
import type { WorktreePreparationSnapshot, WorktreePreparationUpdate } from '../shared/worktreePreparation';

const subscribeIpcEvent = createIpcEventSubscriber(ipcRenderer);

// Bind only named channels here. Fixed arity preserves optional undefined slots
// and prevents extra arguments supplied by a renderer from crossing the bridge.
function forward<Args extends unknown[], Reply>(
  channel: string, arity: Required<Args>['length'] & (1 | 2 | 3 | 4)
): (...args: Args) => Promise<Reply>;
function forward(channel: string, arity: number) {
  switch (arity) {
    case 1: return (a: unknown) => ipcRenderer.invoke(channel, a);
    case 2: return (a: unknown, b: unknown) => ipcRenderer.invoke(channel, a, b);
    case 3: return (a: unknown, b: unknown, c: unknown) => ipcRenderer.invoke(channel, a, b, c);
    case 4: return (a: unknown, b: unknown, c: unknown, d: unknown) => ipcRenderer.invoke(channel, a, b, c, d);
    default: throw new RangeError(`Invalid IPC arity for ${channel}`);
  }
}

function noArgs<Reply>(channel: string) {
  return (): Promise<Reply> => ipcRenderer.invoke(channel);
}

type ActionReply = { ok: boolean; error?: string };
type HarnessModelsRequest = {
  source: { workspaceId: string; rootId: string; rootsRevision?: number };
  requestId: string;
  refresh?: boolean;
  cliRuntimeId?: string;
};
type HarnessModelsError = { ok: false; error: string; cleanupFailed?: true };
type HarnessModelItem = { id: string; name: string; group?: HarnessModelGroup };

const api = {
  boardTodos: {
    loadAttachments: forward<[id: string, key: string], ChatImageAttachment[]>('boardTodos:loadAttachments', 2),
    list: noArgs<BoardTodo[]>('boardTodos:list'),
    save: forward<[input: BoardTodoInput, id?: string], BoardTodo>('boardTodos:save', 2),
    delete: forward<[id: string], void>('boardTodos:delete', 1)
  },
  localStorage: {
    scan: noArgs<LocalStorageSnapshot>('localStorage:scan'),
    startCleanup: forward<[snapshotId: string, selections: LocalStorageSelection[]], { id: string }>('localStorage:startCleanup', 2),
    cleanupStatus: forward<[jobId: string], LocalStorageCleanupJob>('localStorage:cleanupStatus', 1)
  },
  workerRouting: {
    tiers: forward<[workspaceId: string], WorkerRoutingTierSummary[]>('workerRouting:tiers', 1),
    read: forward<[args: WorkerRoutingReadInput], WorkerRoutingSettings>('workerRouting:read', 1),
    save: forward<[args: WorkerRoutingSaveInput], WorkerRoutingSettings>('workerRouting:save', 1),
    followGlobal: forward<[args: WorkerRoutingFollowGlobalInput], WorkerRoutingSettings>('workerRouting:followGlobal', 1),
    reference: forward<[args: { scope: WorkerRoutingScope; config: WorkerTargetConfig }], WorkerTargetReference>('workerRouting:reference', 1),
    validate: forward<[args: { scope: WorkerRoutingScope; targetRef: string }], WorkerTargetReference>('workerRouting:validate', 1),
    resetCooldown: forward<[args: WorkerRoutingResetCooldownInput], WorkerRoutingSettings>('workerRouting:resetCooldown', 1)
  },
  sessionReminders: {
    list: forward<[target: SessionReminderTarget], SessionReminderSnapshot>('sessionReminders:list', 1),
    setCompleted: forward<[target: SessionReminderTarget, scope: string, id: string, done: boolean], SessionReminder>('sessionReminders:setCompleted', 4),
    delete: forward<[target: SessionReminderTarget, scope: string, id: string], void>('sessionReminders:delete', 3)
  },
  feedback: {
    snapshot: noArgs<FeedbackSnapshot>('feedback:snapshot'),
    createManual: forward<[input: ManualFeedbackInput], ManualFeedbackResult>('feedback:createManual', 1),
    update: forward<[id: string, revision: number, draft: FeedbackDraft], FeedbackSnapshot>('feedback:update', 3),
    updateText: forward<[id: string, revision: number, text: string], FeedbackSnapshot>('feedback:updateText', 3),
    reject: forward<[id: string, revision: number], FeedbackSnapshot>('feedback:reject', 2),
    delete: forward<[id: string, revision: number], FeedbackSnapshot>('feedback:delete', 2),
    restore: forward<[id: string, revision: number], FeedbackSnapshot>('feedback:restore', 2),
    prepare: forward<[id: string, revision: number], FeedbackReview>('feedback:prepare', 2),
    duplicate: forward<[id: string, revision: number, match: FeedbackMatch], FeedbackSnapshot>('feedback:duplicate', 3),
    submit: forward<[id: string, revision: number, reviewId: string, distinct: boolean], FeedbackSnapshot>('feedback:submit', 4),
    copyIssueBody: forward<[id: string, revision: number], void>('feedback:copyIssueBody', 2),
    reconcile: forward<[id: string, revision: number, returnToDraft?: boolean], FeedbackSnapshot>('feedback:reconcile', 3)
  },
  agentApps: {
    snapshot: forward<[workspaceId: string], AppSnapshot>('agentApps:snapshot', 1),
    query: forward<[workspaceId: string, query: AppQuery], AppCallResult>('agentApps:query', 2),
    call: forward<[workspaceId: string, call: AppCall], AppCallResult>('agentApps:call', 2),
    setEnabled: forward<[workspaceId: string, appId: string, enabled: boolean], void>('agentApps:setEnabled', 3),
    uninstall: (workspaceId: string, appId: string, deleteData = false): Promise<{ appId: string; dataDeleted: boolean; linkedRemindersStopped: number }> => ipcRenderer.invoke('agentApps:uninstall', workspaceId, appId, deleteData),
    listLibrary: forward<[workspaceId: string], AppLibraryItem[]>('agentApps:listLibrary', 1),
    installFromLibrary: forward<[workspaceId: string, catalogId: string, version?: number], AgentAppDefinition>('agentApps:installFromLibrary', 3),
    publish: forward<[workspaceId: string, appId: string], { catalogId: string; version: number }>('agentApps:publish', 2),
    setPrivate: forward<[workspaceId: string, appId: string, privateApp: boolean], void>('agentApps:setPrivate', 3),
    saveConnection: forward<[workspaceId: string, input: AppConnectionInput], AppConnection>('agentApps:saveConnection', 2),
    testConnection: forward<[workspaceId: string, id: string], { ok: true }>('agentApps:testConnection', 2),
    listFeishuChats: forward<[workspaceId: string, identity: 'bot' | 'user', pageToken?: string], AppFeishuChatPage>('agentApps:listFeishuChats', 3),
    feishuStatus: forward<[workspaceId: string], AppFeishuStatus>('agentApps:feishuStatus', 1),
    startFeishuSetup: forward<[workspaceId: string], { ok: boolean; url?: string; qrDataUrl?: string; error?: string }>('agentApps:startFeishuSetup', 1),
    cancelFeishuSetup: forward<[workspaceId: string], { ok: boolean }>('agentApps:cancelFeishuSetup', 1),
    beginFeishuBinding: forward<[workspaceId: string], AppFeishuStatus>('agentApps:beginFeishuBinding', 1),
    pickImage: forward<[workspaceId: string, appId: string], { canceled: true } | { canceled: false; asset: AppImageAsset }>('agentApps:pickImage', 2),
    dropImage: (workspaceId: string, appId: string, file: File): Promise<AppImageAsset> => ipcRenderer.invoke('agentApps:dropImage', workspaceId, appId, webUtils.getPathForFile(file)),
    readImage: (workspaceId: string, appId: string, assetId: string, thumbnail = false): Promise<{ mime: string; bytes: Uint8Array }> => ipcRenderer.invoke('agentApps:readImage', workspaceId, appId, assetId, thumbnail),
    releaseImage: forward<[workspaceId: string, appId: string, assetId: string], boolean>('agentApps:releaseImage', 3)
  },
  uiWidgets: {
    list: forward<[sessionId: string], UiWidgetSnapshot[]>(invokeChannels['uiWidgets.list'], 1),
    sessionAction: forward<[filePath: string, action: UiWidgetAction, state?: UiWidgetStatePatch], UiWidgetActionResult>(invokeChannels['uiWidgets.sessionAction'], 3),
    read: forward<[filePath: string], UiWidgetSnapshot>(invokeChannels['uiWidgets.read'], 1),
    save: forward<[filePath: string, patch: UiWidgetStatePatch], UiWidgetSnapshot>(invokeChannels['uiWidgets.save'], 2),
    receipt: forward<[filePath: string, receipt: Omit<UiWidgetReceipt, 'updatedAt'>, source: string], UiWidgetSnapshot>(invokeChannels['uiWidgets.receipt'], 3),
    releaseReceipt: forward<[filePath: string, source: string], void>(invokeChannels['uiWidgets.releaseReceipt'], 2),
    action: forward<[filePath: string, action: UiWidgetAction, state?: UiWidgetStatePatch], UiWidgetActionResult>(invokeChannels['uiWidgets.action'], 3)
  },
  capabilityManagement: {
    usageList: input => ipcRenderer.invoke('capabilityManagement:usageList', input),
    usageSet: input => ipcRenderer.invoke('capabilityManagement:usageSet', input),
    skillsList: (scope) => ipcRenderer.invoke('capabilityManagement:skillsList', scope),
    previewSkillConsolidation: (scope, name, skillId?: string): ReturnType<CapabilityManagementAPI['previewSkillConsolidation']> => ipcRenderer.invoke('capabilityManagement:previewSkillConsolidation', scope, name, skillId),
    consolidateSkill: (input): ReturnType<CapabilityManagementAPI['consolidateSkill']> => ipcRenderer.invoke('capabilityManagement:consolidateSkill', input),
    readSkill: (id, scope) => ipcRenderer.invoke('capabilityManagement:readSkill', id, scope),
    saveSkill: (input) => ipcRenderer.invoke('capabilityManagement:saveSkill', input),
    createSkill: (input) => ipcRenderer.invoke('capabilityManagement:createSkill', input),
    setPreferred: (input) => ipcRenderer.invoke('capabilityManagement:setPreferred', input),
    refresh: (scope) => ipcRenderer.invoke('capabilityManagement:refresh', scope),
    mcpList: (workspaceId) => ipcRenderer.invoke('capabilityManagement:mcpList', workspaceId),
    getMcp: (id) => ipcRenderer.invoke('capabilityManagement:getMcp', id),
    saveMcp: (input) => ipcRenderer.invoke('capabilityManagement:saveMcp', input),
    removeMcp: (input) => ipcRenderer.invoke('capabilityManagement:removeMcp', input),
    importMcp: (input) => ipcRenderer.invoke('capabilityManagement:importMcp', input),
    testMcp: (id) => ipcRenderer.invoke('capabilityManagement:testMcp', id),
    setMcpEnabled: (enabled, workspaceId) => ipcRenderer.invoke('capabilityManagement:setMcpEnabled', enabled, workspaceId)
  } satisfies CapabilityManagementAPI,
  sessions: {
    list: noArgs<{
      sessions: SessionMeta[];
      activeId: string | null;
      boardQueues?: import('../shared/boardNext').BoardQueue[];
      schedulerByWs?: Record<string, import('../shared/schedulerStatus').SchedulerStatus>;
    }>('sessions:list'),
    create: <Report extends boolean = false>(opts?: {
      extensionSource?: ExtensionTaskSource;
      cliLaunchOptions?: import('../shared/cliLaunchOptions').CliLaunchOptions;
      activate?: boolean;
      name?: string;
      runtime?: string;
      cwd?: string;
      workspaceId?: string;
      rootId?: string;
      rootsRevision?: number;
      shellProfileId?: string;
      isolate?: boolean;
      isolationGroups?: WorkspaceWorktreeGroupSelection[];
      /** GUI（chat surface）会话初始态；仅 chat runtime 生效 */
      guiMode?: GuiWorkerMode;
      configurePermissions?: boolean;
      nativeConfig?: NativeConfigIntent;
      piModeId?: string;
      model?: { providerId: string; modelId: string; };
      thinking?: GuiThinkingLevel;
      modelParameters?: ModelParameterValues;
      /** 预检逃生门：true=跳过 runtime 可用性预检强创 */
      force?: boolean;
      reportWorktreeDiskSpace?: Report;
    }): Promise<import('../shared/worktreeStoragePolicy').WorktreeCreationResult<SessionMeta, Report>> =>
      ipcRenderer.invoke('sessions:create', opts),
    composerFork: forward<[args: { sessionId: string; workspaceId: string; name?: string }], import('../shared/canvasHandover').ComposerForkResult>('sessions:composerFork', 1),
    canvasFork: forward<[sourceId: string], { session: SessionMeta; }>('sessions:canvasFork', 1),
    canvasHandover: forward<[sourceId: string], import('../shared/canvasHandover').CanvasHandoverDraft>('sessions:canvasHandover', 1),
    canvasHandoverCancel: forward<[jobId: string], { ok: boolean; }>('sessions:canvasHandoverCancel', 1),
    select: (id: string) => ipcRenderer.invoke('sessions:select', id),
    prepareJump: forward<[id: string], { ok: boolean }>('sessions:prepareJump', 1),
    continueArchived: (id: string) => ipcRenderer.invoke('sessions:continueArchived', id),
    deselect: forward<[id: string], boolean>('sessions:deselect', 1),
    touchUsed: (id: string) => ipcRenderer.send('sessions:touch-used', id),
    archivedTerminalHistory: forward<[id: string], string>('sessions:archivedTerminalHistory', 1),
    readWorkerDeliveryReport: forward<[sessionId: string, messageId: string], { subject?: string; text: string }>('sessions:readWorkerDeliveryReport', 2),
    readMailBody: forward<[ref: import('../shared/mailActivity').MailBodyRef], string | null>('sessions:readMailBody', 1),
    deletePreview: forward<[id: string], SessionDeletePreview>('sessions:deletePreview', 1),
    previewArchiveDelete: forward<[id: string, workspaceId: string], SessionDeletePreview>('sessions:previewArchiveDelete', 2),
    archiveAndDelete: forward<[id: string, workspaceId: string, options: SessionDeleteOptions], void>('sessions:archiveAndDelete', 3),
    cleanupArchivedWorktree: forward<[id: string], { ok: boolean; message?: string }>('sessions:cleanupArchivedWorktree', 1),
    close: (id: string, options?: SessionDeleteOptions) => ipcRenderer.invoke('sessions:close', id, options),
    setConfigurePermissions: forward<[sessionId: string, enabled: boolean], ActionReply>('sessions:setConfigurePermissions', 2),
    rename: (id: string, name: string) => ipcRenderer.invoke('sessions:rename', id, name),
    setPinned: (id: string, pinned: boolean) => ipcRenderer.invoke('sessions:setPinned', id, pinned),
    setArchived: (id: string, archived: boolean, selectionHint?: import('../shared/workspaceActiveSession').ArchiveSelectionHint, confirmed?: string[]) =>
      ipcRenderer.invoke('sessions:setArchived', id, archived, selectionHint, confirmed),
    setPhase: (id: string, phase: { value: 'idle' | 'needs_you' | 'done'; }) =>
      ipcRenderer.invoke('sessions:setPhase', id, phase),
    markProcessed: (id: string, confirmed?: string[], deliveryRef?: string) =>
      ipcRenderer.invoke('sessions:markProcessed', id, confirmed, deliveryRef),
    completeAndArchive: (args: { sessionIds: string[]; workspaceId?: string; deliveryRefs?: Record<string, string> }) =>
      ipcRenderer.invoke('sessions:completeAndArchive', args),
    deliveryPreview: forward<[args: import('../shared/deliveryReview').DeliveryPreviewRequest],
      import('../shared/deliveryReview').DeliveryPreviewResult>('sessions:deliveryPreview', 1),
    review: (args: import('../shared/deliveryReview').SessionReviewRequest): Promise<{
      ok: boolean;
      decision?: string;
      merged?: boolean;
      injected?: boolean;
      message?: string;
      error?: string;
    }> => ipcRenderer.invoke('sessions:review', args),
    discardWorktree: forward<[id: string], { ok: boolean; message?: string; }>('sessions:discardWorktree', 1),
    previewForceRemoveUnregistered: forward<[id: string, path: string], { token: string; path: string; branch: string }>('sessions:previewForceRemoveUnregistered', 2),
    forceRemoveUnregistered: forward<[id: string, token: string], { ok: boolean; message?: string }>('sessions:forceRemoveUnregistered', 2),
    delegate: <Report extends boolean = false>(input: {
      extensionSource?: ExtensionTaskSource;
      cliLaunchOptions?: import('../shared/cliLaunchOptions').CliLaunchOptions;
      select?: boolean;
      task: string;
      runtime?: string;
      workspaceId?: string;
      rootId?: string;
      rootsRevision?: number;
      isolate: boolean;
      cwd?: string;
      isolationGroups?: WorkspaceWorktreeGroupSelection[];
      name?: string;
      /** GUI（chat surface）会话初始态；仅 chat runtime 生效 */
      guiMode?: GuiWorkerMode;
      configurePermissions?: boolean;
      nativeConfig?: NativeConfigIntent;
      piModeId?: string;
      model?: { providerId: string; modelId: string; };
      thinking?: GuiThinkingLevel;
      modelParameters?: ModelParameterValues;
      handoverDraftId?: string;
      handoverSupplement?: string;
      attachments?: ChatImageAttachment[];
      submissionId?: string;
      previousQueueId?: string;
      reportWorktreeDiskSpace?: Report;
    }): Promise<import('../shared/worktreeStoragePolicy').WorktreeCreationResult<TaskDelegateResult, Report>> =>
      ipcRenderer.invoke('tasks:delegate', input),
    observeDelegations: forward<[input: { workspaceId: string; queueId?: string }],
      { delegations: import('../shared/delegation').DelegationReceipt[] }>('tasks:observeDelegations', 1),
    cancelDelegation: forward<[input: { workspaceId: string; queueId: string; queueRevision: number }],
      import('../shared/delegation').DelegationCancellation>('tasks:cancelDelegation', 1),
    recommendIsolate: noArgs<boolean>('sessions:recommendIsolate'),
    /** 新建任务预检：隔离推荐 + 主仓 dirty（null=git 不可用未知） */
    precheck: forward<[workspaceId?: string, rootId?: string, rootsRevision?: number], { isolate: boolean; dirty: boolean | null; }>('sessions:precheck', 3),
    respawn: (id: string, intent?: TerminalRestartIntent) => ipcRenderer.invoke('sessions:respawn', id, intent),
    resumeInterrupted: forward<[id: string], {
      session: SessionMeta;
      brief: string;
      sourceId: string;
      messageStored?: boolean;
      messageId?: string;
      idempotencyKey?: string;
      state?: 'awaiting-brief';
      message?: string;
      error?: string;
      injected?: boolean;
      queued?: boolean;
    }>('sessions:resumeInterrupted', 1),
    /** Durable task/review mail; saving does not mean the recipient has read it. */
    sendMessage: forward<[args: { sessionId: string; text: string; idempotencyKey?: string }], SessionMessageIpcResult>('sessions:sendMessage', 1),
  },
  desktopSetup: {
    status: noArgs<DesktopSetupStatus>('desktopSetup:status'),
    openSettings: forward<[permission: DesktopSetupPermission], DesktopSettingsOpenResult>('desktopSetup:openSettings', 1),
    requestPermission: forward<[permission: DesktopSetupPermission], DesktopPermissionRequestResult>('desktopSetup:requestPermission', 1),
    revealApp: noArgs<DesktopAppRevealResult>('desktopSetup:revealApp')
  },
  shell: {
    listProfiles: noArgs<ShellProfile[]>('shell:listProfiles'),
    /** 设置页 Shell 区块：本机探测结果 + 手工 Git Bash 路径与存在性 */
    getInfo: noArgs<ShellEnvInfo>('shell:getInfo'),
    openExternal: forward<[url: string], ActionReply>('shell:openExternal', 1),
    openPath: forward<[absPath: string], ActionReply>('shell:openPath', 1),
    revealPath: forward<[absPath: string], ActionReply>('shell:revealPath', 1),
    statPaths: forward<[absPaths: string[]], Record<string, { exists: boolean; isFile: boolean; isDirectory: boolean; }>>('shell:statPaths', 1),
    pathForFile: (file: File): string => webUtils.getPathForFile(file),
    clipboardFiles: noArgs<ChatImageAttachment[]>('shell:clipboardFiles'),
    /** 文件树拖出：主进程 startDrag，使终端等按 Files 接收；多选拖出传路径数组 */
    startPathDrag: (absPath: string | string[]): void => {
      ipcRenderer.send('shell:startPathDrag', absPath);
    }
  },
  notify: {
    list: forward<[workspaceId: string], WorkspaceNotifyItem[]>('notify:list', 1),
    /** 本机是否具备系统通知能力（F-01 兜底：设置页「通知」节的条件提示条） */
    capability: noArgs<boolean>('notify:capability'),
    /** 输入区（composer）失败/被拒提示 → 系统桌面 toast（输入框上方 hint 条已移除） */
    toast: forward<[input: { text: string; workspaceId?: string; label?: string }], { ok: boolean }>('notify:toast', 1)
  },
  browser: {
    restore: noArgs<BrowserTabsPayload>('browser:restore'),
    replayPanelHistory: forward<[args: BrowserPanelReplayRequest], BrowserTabInfo>('browser:replay-panel-history', 1),
    retainPanelHistory: forward<[keys: string[]], void>('browser:retain-panel-history', 1),
    open: forward<[args: { url?: string; workspaceId?: string; sessionId?: string; scope?: 'workspace' | 'session'; openerId?: string; newTab?: boolean; background?: boolean; restoreShell?: boolean; }], { id: string; }>('browser:open', 1),
    setOwner: forward<[args: { id: string; workspaceId: string; sessionId: string; scope: 'workspace' | 'session' }], { ok: boolean }>('browser:setOwner', 1),
    close: forward<[args: { id: string; }], { ok: boolean; tab?: BrowserTabInfo; }>('browser:close', 1),
    bookmarkFavicon: forward<[args: { id: string; }], { dataUrl: string | null; }>('browser:bookmark-favicon', 1),
    activate: forward<[args: { id: string; }], { ok: boolean; }>('browser:activate', 1),
    navigate: forward<[args: { id: string; input: string; }], { ok: boolean; }>('browser:navigate', 1),
    nav: forward<[args: { id?: string; dir: 'back' | 'forward' | 'refresh'; }], { ok: boolean; }>('browser:nav', 1),
    devtools: forward<[args: { id: string; }], { ok: boolean; }>('browser:devtools', 1),
    /** webview did-attach 上报（主进程注册表绑定 + 事件接线） */
    guestAttach: forward<[args: { tabId: string; webContentsId: number; }], { ok: boolean; reason?: string }>('browser:guest-attach', 1),
    /** webview 卸载/销毁上报（壳保留、绑定清除） */
    guestDetach: forward<[args: { tabId: string; webContentsId: number; }], { ok: boolean; }>('browser:guest-detach', 1),
    /** 露条态滚轮转发（主进程经 CDP Input 域滚动 guest） */
    focusAck: forward<[args: BrowserFocusAck], { ok: boolean }>('browser:focus-ack', 1),
    wheelForward: forward<[args: BrowserWheelPayload], { ok: boolean; }>('browser:wheel-forward', 1),
    /** 崩溃错误态手动重试（清零退避计数并 reload） */
    retryCrash: forward<[args: { id: string; }], { ok: boolean; }>('browser:retry-crash', 1),
    /** webview preload 路径（<webview preload> 属性；弹窗同步桥） */
    preloadPath: noArgs<{ path: string; }>('browser:preload-path'),
    /** 标签栏布局偏好（宽度 140-320 / 收起）；主进程合并写进 config.browser */
    setTabbar: forward<[args: { width?: number; collapsed?: boolean; }], { ok: boolean; }>('browser:setTabbar', 1),
    /** 元素拾取（DevTools 式）：结果经 browser:picked 事件回传 */
    pick: noArgs<{ ok: boolean; }>('browser:pick'),
    cancelPick: noArgs<{ ok: boolean; }>('browser:cancelPick'),
    cdp: noArgs<{ enabled: boolean; port: number; }>('browser:cdp')
  },
  pty: {
    input: (sessionId: string, data: string) => ipcRenderer.send('pty:input', sessionId, data),
    submitComposer: forward<[sessionId: string, text: string, attachments?: ChatImageAttachment[]], { ok: boolean; error?: string; warning?: string; viaFile?: boolean }>('pty:submitComposer', 3),
    resize: (sessionId: string, cols: number, rows: number) =>
      ipcRenderer.send('pty:resize', sessionId, cols, rows),
    getBuffer: forward<[sessionId: string], string>('pty:getBuffer', 1),
    getSnapshot: forward<[sessionId: string], import('../shared/types').PtyBufferSnapshot | undefined>('pty:getSnapshot', 1),
    hostQuestions: forward<[sessionId: string], import('../shared/ipcEvents').IpcEventMap['pty:hostQuestions']['records']>('pty:hostQuestions', 1),
    answerHostQuestion: forward<[sessionId: string, questionId: string, action: 'answer' | 'abort', answers?: ChatUserQuestionView['answers']], { ok: boolean }>('pty:answerHostQuestion', 4)
  },
  turnChanges: {
    list: forward<[owner: TurnChangeOwner], { ok: boolean; entries: TurnReviewEntry[]; error?: string }>(invokeChannels['turnChanges.list'], 1),
    diff: (...args: Parameters<typeof turnDiffPayload>): Promise<{ ok: boolean; diff?: string; error?: string }> =>
      ipcRenderer.invoke(invokeChannels['turnChanges.diff'], turnDiffPayload(...args)),
    revert: forward<[target: TurnChangeTarget], TurnRevertResult>(invokeChannels['turnChanges.revert'], 1)
  },
  expertFriends: {
    list: forward<[workspaceId: string], ExpertFriendSummary[]>('expertFriends:list', 1),
    detail: forward<[workspaceId: string, expertId: string], ExpertFriendDetails>('expertFriends:detail', 2),
    create: forward<[workspaceId: string, input: ExpertFriendProfileInput], ExpertFriendSummary>('expertFriends:create', 2),
    delete: forward<[workspaceId: string, expertId: string], boolean>('expertFriends:delete', 2),
    update: forward<[workspaceId: string, expertId: string, input: ExpertFriendProfileInput], ExpertFriendSummary>('expertFriends:update', 3)
  },
  agentSession: {
    describeNativeConfig: forward<[args: { runtimeId: string; presetId?: string; source: { workspaceId: string; rootId: string; rootsRevision?: number; cwd?: string }; refresh?: boolean }], NativeConfigSnapshot | null>('agentSession:describeNativeConfig', 1),
    getNativeConfig: forward<[sessionId: string], NativeConfigSnapshot | null>('agentSession:getNativeConfig', 1),
    refreshNativeConfig: forward<[sessionId: string], NativeConfigSnapshot | null>('agentSession:refreshNativeConfig', 1),
    setNativeConfig: (sessionId: string, change: NativeConfigChange): Promise<{
      ok: boolean; error?: string; pending?: true; snapshot?: NativeConfigSnapshot
    }> => ipcRenderer.invoke('agentSession:setNativeConfig', sessionPayloads.setNativeConfig(sessionId, change)),
    getModelParameters: forward<[sessionId: string], ModelParameterSnapshot | null>('agentSession:getModelParameters', 1),
    describeModelParameters: forward<[target: { runtimeId: string; providerId?: string; modelId?: string; piModeId?: string; cwd?: string; refresh?: boolean;
      source?: { workspaceId: string; rootId: string; rootsRevision?: number; cwd?: string } }], ModelParameterContext | null>('agentSession:describeModelParameters', 1),
    setModelParameters: (sessionId: string, changes: Record<string, string | null>): Promise<{
      ok: boolean; error?: string; applied?: 'immediate' | 'next-turn'; snapshot?: ModelParameterSnapshot
    }> => ipcRenderer.invoke('agentSession:setModelParameters', sessionPayloads.setModelParameters(sessionId, changes)),
    saveParameterProfiles: forward<[profiles: ModelParameterProfile[]], { ok: boolean; error?: string; profiles?: ModelParameterProfile[] }>('agentSession:saveParameterProfiles', 1),
    send: (
      sessionId: string,
      text: string,
      images?: ChatImageAttachment[],
      opts?: { steerOnBusy?: boolean; }
    ): Promise<GuiWorkerSendResult> =>
      ipcRenderer.invoke('agentSession:send', { sessionId, text, images, ...opts }),
    abort: (...args: Parameters<typeof abortPayload>): Promise<void> =>
      ipcRenderer.invoke('agentSession:abort', abortPayload(...args)),
    retry: forward<[sessionId: string, messageId?: string], ActionReply>('agentSession:retry', 2),
    recallAborted: (...args: Parameters<typeof recallAbortedPayload>): Promise<{
      ok: boolean;
      text?: string;
      images?: ChatImageAttachment[];
      error?: string;
    }> => ipcRenderer.invoke('agentSession:recallAborted', recallAbortedPayload(...args)),
    compact: forward<[args: { sessionId: string; instructions?: string; }], import('../shared/piEvents').PiCompactResult>('agentSession:compact', 1),
    respondApproval: forward<[args: {
      sessionId: string;
      approvalId: string;
      approved?: boolean;
      nativeChoiceId?: string;
      reason?: string;
    }], { ok: boolean; }>('agentSession:respondApproval', 1),
    respondUserQuestion: forward<[args: {
      sessionId: string;
      questionId: string;
      action: 'answer' | 'abort';
      answers?: Array<{ id: string; selected: string[]; custom?: string; }>;
    }], { ok: boolean; }>('agentSession:respondUserQuestion', 1),
    setMode: (
      sessionId: string,
      mode: GuiWorkerMode
    ): Promise<ActionReply> =>
      ipcRenderer.invoke('agentSession:setMode', sessionPayloads.setMode(sessionId, mode)),
    listPiModes: noArgs<Array<{
        id: string;
        name: string;
        description: string;
        trust: 'system' | 'user';
        order: number;
        broken: string | undefined;
      }> | null>('agentSession:listPiModes'),
    listAcpAgents: noArgs<Array<{
        id: string;
        name: string;
        description: string;
        trust: 'system' | 'user';
        order: number;
        broken: string | undefined;
      }> | null>('agentSession:listAcpAgents'),
    getHarnessModelSelections: noArgs<import('../shared/harnessModelSelection').HarnessModelSelections>('agentSession:getHarnessModelSelections'),
    setHarnessModelSelection: forward<[args: { key: string; modelIds: string[] | null }], import('../shared/harnessModelSelection').HarnessModelSelections>('agentSession:setHarnessModelSelection', 1),
    listAcpModels: forward<[args: HarnessModelsRequest & { agentId: string; modelId?: string }],
      { ok: true; items: HarnessModelItem[]; currentModelId?: string } | HarnessModelsError
    >('agentSession:listAcpModels', 1),
    refreshHarnessModelCatalogs: forward<[requestId: string], import('../shared/harnessCatalogRefresh').HarnessCatalogRefreshResult>('agentSession:refreshHarnessModelCatalogs', 1),
    listLocalHarnessModels: forward<[args: HarnessModelsRequest & {
      runtimeId: 'claude' | 'pi-external' | 'omp' | 'zcode-gui' | 'muse-gui'
    }], {
      ok: true;
      items: Array<HarnessModelItem & { resolvedModel?: string; effortLevels?: string[] }>;
      currentModelId?: string;
    } | HarnessModelsError>('agentSession:listLocalHarnessModels', 1),
    getSessionHarnessModelState: forward<[sessionId: string], { ok: true; expected: SessionHarnessModelExpected } | { ok: false; error: string }>('agentSession:getSessionHarnessModelState', 1),
    listSessionHarnessModels: forward<[args: {
      sessionId: string; requestId: string; expected: SessionHarnessModelExpected; refresh?: boolean
    }], {
      ok: true; runtimeId: string; agentId?: string;
      items: Array<{ id: string; name: string }>; currentModelId?: string; warning?: string
    } | HarnessModelsError>('agentSession:listSessionHarnessModels', 1),
    cancelHarnessModels: forward<[requestId: string], { ok: boolean }>('agentSession:cancelHarnessModels', 1),
    listHarnessPickerChoices: noArgs<HarnessPickerAvailability>('agentSession:listHarnessPickerChoices'),
    readHarnessPickerCatalog: forward<[request: HarnessPickerRequest], HarnessPickerResult>('agentSession:readHarnessPickerCatalog', 1),
    setModelConfiguration: forward<[request: SetModelConfigurationInput], SetModelConfigurationResult>('agentSession:setModelConfiguration', 1),
    listCodexModels: (target: string | { workspaceId: string; rootId: string; rootsRevision?: number }, refresh?: boolean): Promise<import('../shared/codexModels').CodexModelListResult> =>
      ipcRenderer.invoke('codex:listModels', sessionPayloads.listCodexModels(target, refresh)),
    claudeStatus: noArgs<import('../shared/claudeGui').ClaudeGuiStatus>(invokeChannels['agentSession.claudeStatus']),
    setPiMode: (
      sessionId: string,
      modeId: string
    ): Promise<ActionReply> =>
      ipcRenderer.invoke('agentSession:setPiMode', sessionPayloads.setPiMode(sessionId, modeId)),
    setModel: (
      sessionId: string,
      model: { providerId: string; modelId: string; params?: Array<{ id: string; value: string; }>; } | null,
      expected?: SessionHarnessModelExpected
    ): Promise<{ ok: boolean; error?: string; warning?: string; applied?: 'immediate' | 'next-turn' | 'next-reconnect'; }> =>
      ipcRenderer.invoke('agentSession:setModel', { sessionId, model, ...(expected ? { expected } : {}) }),
    setThinking: (
      sessionId: string,
      level: GuiThinkingLevel | null
    ): Promise<{ ok: boolean; error?: string; applied?: 'immediate' | 'next-turn' | 'next-reconnect'; }> =>
      ipcRenderer.invoke('agentSession:setThinking', sessionPayloads.setThinking(sessionId, level)),
    planAction: (...args: Parameters<typeof planActionPayload>): Promise<ActionReply> =>
      ipcRenderer.invoke('agentSession:planAction', planActionPayload(...args)),
    search: forward<[sessionId: string, query: string, name: string, requestId: string], ChatSearchOutcome<ChatSearchHit[]>>('agentSession:search', 4),
    searchCancel: forward<[requestId: string], void>('agentSession:searchCancel', 1),
    injectionDetails:forward<[sessionId:string, reference:GuiInjectionDetailRef], GuiInjectionDetailsResult>('agentSession:injectionDetails', 2),
    engineInput: forward<[sessionId: string, messageId: string, ref: string], string | null>('agentSession:engineInput', 3),
    modelRequestRecording: forward<[sessionId: string], boolean>('agentSession:modelRequestRecording', 1),
    setModelRequestRecording: forward<[sessionId: string, enabled: boolean], boolean>('agentSession:setModelRequestRecording', 2),
    modelRequests: forward<[sessionId: string, before?: number], ModelRequestRow[]>('agentSession:modelRequests', 2),
    modelRequestBody: forward<[sessionId: string, id: number], string | null>('agentSession:modelRequestBody', 2),
    exportModelRequests: forward<[sessionId: string, id?: number], ModelRequestExportResult>('agentSession:exportModelRequests', 2),
    modelRequestCompression: forward<[sessionId: string, id: number], RequestCompression[]>('agentSession:modelRequestCompression', 2),
    modelRequestSource: forward<[sessionId: string, id: number, source: string, offset: number], { text: string; next: number | null } | null>('agentSession:modelRequestSource', 4),
    metadataTimeline:forward<[sessionId:string, kind:GuiMetadataKind, before?:number, limit?:number], GuiMetadataTimelineResult>('agentSession:metadataTimeline', 4),
    replayMaterial: forward<[sessionId: string, beforeMessageIds?: readonly string[]], import('../shared/sessionReplay').SessionReplayMaterial>('agentSession:replayMaterial', 2),
    historyRange: forward<[sessionId: string, before?: number, limit?: number, targetMessageId?: string], GuiWorkerHistoryPage | null>('agentSession:getHistoryRange', 4),
    clear: forward<[sessionId: string], { ok: boolean; }>('agentSession:clear', 1),
    cancelQueued: (sessionId: string, messageId: string): Promise<ActionReply> =>
      ipcRenderer.invoke('agentSession:cancelQueued', sessionPayloads.cancelQueued(sessionId, messageId)),
    editQueued: (sessionId: string, messageId: string, text: string): Promise<ActionReply> =>
      ipcRenderer.invoke('agentSession:editQueued', sessionPayloads.editQueued(sessionId, messageId, text)),
    reorderQueued: (sessionId: string, orderedIds: string[]): Promise<ActionReply> =>
      ipcRenderer.invoke('agentSession:reorderQueued', sessionPayloads.reorderQueued(sessionId, orderedIds)),
    fork: (
      sessionId: string,
      uptoMessageId?: string
    ): Promise<GuiWorkerForkResult> =>
      ipcRenderer.invoke('agentSession:fork', sessionPayloads.fork(sessionId, uptoMessageId))
  },
  bgTasks: {
    list: forward<[sessionId: string], import('../shared/backgroundTasks').BgTaskListResult>('bgTasks:list', 1),
    kill: forward<[taskId: string], boolean>('bgTasks:kill', 1),
    remove: forward<[taskId: string], boolean>('bgTasks:remove', 1),
    clearFinished: forward<[sessionId: string], number>('bgTasks:clearFinished', 1),
    markRead: forward<[sessionId: string], boolean>('bgTasks:markRead', 1),
    /** 订阅子代理消息整包（面板打开时才要；关着推的每一包都白扔） */
    subscribeMessages: (sessionId: string, on: boolean): Promise<boolean> =>
      ipcRenderer.invoke('bgTasks:subscribeMessages', sessionId, on)
  },
  workflow: {
    graphControl: forward<[workspaceId: string, runId: string, action: import('../shared/workflowGraphActions').WorkflowGraphAction, options?: import('../shared/workflowGraphActions').WorkflowGraphActionOptions], void>('workflow:graphControl', 4),
    navigation: forward<[workspaceId: string], WorkflowNavigation>('workflow:navigation', 1),
    definitionDetails: forward<[workspaceId: string, workflowId: string], WorkflowDefinitionDetails | null>('workflow:definitionDetails', 2),
    updateDefinition: forward<[workspaceId: string, workflowId: string, edit: WorkflowDefinitionUpdate], boolean>('workflow:updateDefinition', 3),
    start: forward<[workspaceId: string, workflowId: string, args: Record<string, unknown>, fingerprint: string], string | null>('workflow:start', 4),
    runDetails: forward<[workspaceId: string, runId: string], WorkflowRunDetailsResult>('workflow:runDetails', 2),
    overview: forward<[workspaceId: string], WorkflowOverview>('workflow:overview', 1),
    /** 审批传布尔决策。问题表单可传选项原文、选项数组或文字。 */
    answer: forward<[workspaceId: string, runId: string, askId: string, answer: boolean | string | string[]], boolean>('workflow:answer', 4),
    trust: forward<[workspaceId: string, name: string, fingerprint: string], boolean>('workflow:trust', 3),
    revokeTrust: forward<[workspaceId: string, name: string], boolean>('workflow:revokeTrust', 2),
    /** 停用 / 启用该工作流的定时与事件触发（文件不动） */
    setTriggers: forward<[workspaceId: string, name: string, enabled: boolean], boolean>('workflow:setTriggers', 3),
    /** 删除工作流目录（移到系统回收站；有运行中的 run 时拒绝） */
    delete: forward<[workspaceId: string, name: string], boolean>('workflow:delete', 2),
    /** 清理运行历史：只删已结束的 run（不给 runIds 即全部），返回删除条数 */
    clearRuns: forward<[workspaceId: string, runIds?: string[]], number>('workflow:clearRuns', 2)
  },
  chat: {
    send: forward<[text: string, workspaceId?: string, images?: ChatImageAttachment[]], { accepted: boolean; error?: string; }>('chat:send', 3),
    retry: forward<[workspaceId?: string], { accepted: boolean; error?: string; }>('chat:retry', 1),
    recallAborted: forward<[messageId?: string, workspaceId?: string], {
      ok: boolean;
      text?: string;
      images?: ChatImageAttachment[];
      error?: string;
    }>('chat:recallAborted', 2),
    stop: forward<[workspaceId?: string], { stopped: boolean; }>('chat:stop', 1),
    compact: forward<[instructions?: string, workspaceId?: string], import('../shared/piEvents').PiCompactResult>('chat:compact', 2),
    cancelQueued: forward<[messageId: string, workspaceId?: string], boolean>('chat:cancelQueued', 2),
    sendNow: forward<[text: string, workspaceId?: string], SendNowResult>('chat:sendNow', 2),
    editQueued: forward<[messageId: string, text: string, workspaceId?: string], boolean>('chat:editQueued', 3),
    reorderQueued: forward<[orderedIds: string[], workspaceId?: string], boolean>('chat:reorderQueued', 2),
    getMode: forward<[workspaceId?: string], AgentMode>('chat:getMode', 1),
    setMode: forward<[mode: AgentMode, workspaceId?: string], AgentMode>('chat:setMode', 2),
    planAction: forward<[action: 'execute' | 'abandon', workspaceId?: string], ActionReply>('chat:planAction', 2),
    search: forward<[workspaceId: string, query: string, name: string, requestId: string], ChatSearchOutcome<ChatSearchHit[]>>('chat:search', 4),
    searchCancel: forward<[requestId: string], void>('chat:searchCancel', 1),
    historyRange: forward<[workspaceId?: string, before?: number, limit?: number, targetMessageId?: string], ChatHistoryPage>('chat:historyRange', 4),
    state: forward<[workspaceId?: string, backgroundTurnId?: string], {
      busy: boolean; schedulerBackground: boolean; schedulerBackgroundTurnId?: string;
      backgroundMessage?: ChatMessage;
    }>('chat:state', 2),
    sessionsList: forward<[workspaceId?: string], AgentSessionSummary[]>(invokeChannels['chat.sessionsList'], 1),
    sessionOpen: forward<[workspaceId: string, sessionFile: string], ActionReply>(invokeChannels['chat.sessionOpen'], 2),
    sessionRename: forward<[workspaceId: string, sessionFile: string, name: string], ActionReply>(invokeChannels['chat.sessionRename'], 3),
    sessionDelete: forward<[workspaceId: string, sessionFile: string], ActionReply>(invokeChannels['chat.sessionDelete'], 2),
    fork: forward<[messageId: string, workspaceId?: string], { ok: boolean; sessionFile?: string; originalSessionFile?: string; error?: string; }>('chat:fork', 2),
    context: (workspaceId?: string) =>
      ipcRenderer.invoke('chat:context', workspaceId),
    switchModel: forward<[
      model: { providerId: string; modelId: string } | null, workspaceId?: string, options?: SetDispatchModelConfigurationOptions
    ], {
      ok: boolean; error?: string; thinkingReset?: boolean; thinkingUnknown?: boolean;
      applied?: import('../shared/sessionModelChange').SessionChangeApplied; warning?: string
    }>('chat:switchModel', 3),
    setThinking: forward<[level: string | null, workspaceId?: string], {
      ok: boolean;
      error?: string;
      thinkingLevel: string | null;
      available: boolean;
    }>('chat:setThinking', 2),
    clear: (workspaceId?: string) =>
      ipcRenderer.invoke('chat:clear', workspaceId),
    respondUserQuestion: forward<[args: {
      workspaceId?: string;
      questionId: string;
      action: 'answer' | 'abort';
      answers?: Array<{ id: string; selected: string[]; custom?: string; }>;
    }], { ok: boolean; }>('chat:respondUserQuestion', 1)
  },
  agent: {
    listSkills: forward<[workspaceId?: string, target?: CapabilityTargetId, sessionId?: string, rootId?: string], { skills: AgentSkillInfo[]; error?: string; }>('agent:listSkills', 4)
  },
  usage: {
    summary: forward<[query?: UsageSummaryQuery], UsageSummary>('usage:summary', 1),
    llmCall: forward<[id: string], UsageLlmCall | null>('usage:llm-call', 1),
    harnessQuotas: (refresh = false, rowId?: string): Promise<import('../shared/harnessQuota').HarnessQuotaSnapshot> =>
      ipcRenderer.invoke('usage:harness-quotas', refresh, rowId)
  },
  textTools: {
    run: forward<[req: TextToolRunRequest], TextToolRunResult>('textTools:run', 1)
  },
  services: {
    list: (workspaceId?: string) => ipcRenderer.invoke('services:list', workspaceId),
    get: (serviceId: string) => ipcRenderer.invoke('services:get', serviceId),
    runs: forward<[serviceId: string], { runs: TaskRun[]; }>('services:runs', 1),
    create: (options: unknown) => ipcRenderer.invoke('services:create', options),
    update: (serviceId: string, patch: unknown) =>
      ipcRenderer.invoke('services:update', serviceId, patch),
    runNow: (serviceId: string) => ipcRenderer.invoke('services:runNow', serviceId),
    enable: (serviceId: string) => ipcRenderer.invoke('services:enable', serviceId),
    disable: (serviceId: string) => ipcRenderer.invoke('services:disable', serviceId),
    delete: (serviceId: string) => ipcRenderer.invoke('services:delete', serviceId)
  },
  config: {
    get: noArgs<AppConfig>('config:get'),
    waitingTips: noArgs<import('../shared/waitingTips').WaitingTipsResult>('config:waitingTips'),
    update: (patch: Partial<AppConfig>, expectedLlm?: AppConfig['llm'] | null): Promise<AppConfig> =>
      expectedLlm === undefined ? ipcRenderer.invoke('config:update', patch) : ipcRenderer.invoke('config:update', patch, expectedLlm),
    testLlm: forward<[provider: {
      baseUrl: string;
      apiKey: string;
      model?: string;
      api?: LlmApiProtocol;
      requestFields?: import('../shared/modelRequestFields').RequestFields;
    }], LlmTestResult>('config:testLlm', 1),
    /** pi-ai 内置目录（添加供应商/模型徽章数据源）；null = 目录不可用，UI 回落静态 preset */
    piCatalog: noArgs<import('../shared/piCatalog').PiCatalogView | null>('config:piCatalog'),
    coreModelInput: forward<[selection: { providerId: string; modelId: string }], { supportsImages: boolean }>('config:coreModelInput', 1),
    providerModelCatalog: (provider: import('../shared/providerModelCatalog').ProviderModelCatalogRequest, refresh = false): Promise<import('../shared/providerModelCatalog').ProviderModelCatalogResult> =>
      ipcRenderer.invoke('config:providerModelCatalog', provider, refresh)
  },
  inboundMcp: {
    status: noArgs<import('../shared/inboundMcp').InboundMcpSetupStatus>('inboundMcp:status'),
    install: noArgs<import('../shared/inboundMcp').InboundMcpSetupStatus>('inboundMcp:install')
  },
  sshWorkspace: {
    list: noArgs<SshListReply>('sshWorkspace:list'),
    overview: forward<[workspaceId: string, localOnly?: boolean], SshReply<{ overview: import('../shared/sshWorkspace').DeviceOverview }>>('sshWorkspace:overview', 2),
    change: forward<[workspaceId: string, input: import('../shared/sshWorkspace').DeviceChange], SshReply>('sshWorkspace:change', 2),
    attach: forward<[requestId: string, choiceId: string], SshConnectReply>('sshWorkspace:attach', 2),
    browse: forward<[id: string, requestId: string], SshDiscoverReply>('sshWorkspace:browse', 2),
    hosting: forward<[enabled?: boolean], SshReply<{ status: SshHostingStatus }>>('sshWorkspace:hosting', 1),
    discover: forward<[input: SshDiscoverInput], SshDiscoverReply>('sshWorkspace:discover', 1),
    select: forward<[requestId: string, choiceId: string], SshConnectReply>('sshWorkspace:select', 2),
    connect: forward<[input: SshConnectInput], SshConnectReply>('sshWorkspace:connect', 1),
    cancel: forward<[requestId: string], SshReply>('sshWorkspace:cancel', 1),
    chooseKey: noArgs<SshKeyReply>('sshWorkspace:chooseKey'),
    focus: forward<[id: string], SshReply>('sshWorkspace:focus', 1),
    disconnect: forward<[id: string], SshReply>('sshWorkspace:disconnect', 1),
    forget: forward<[id: string], SshReply>('sshWorkspace:forget', 1)
  },
  accountSync: {
    run: forward<[action: import('../shared/accountSync').AccountAction], import('../shared/accountSync').AccountResult>('accountSync:run', 1),
    editing: forward<[active: boolean], { ok: true } | { ok: false; error: string }>('accountSync:editing', 1)
  },
  mobileRemote: {
    status: noArgs<MobileRemoteStatus>('mobileRemote:status'),
    saveRendezvous: forward<[change: MobileRendezvousChange | null], MobileRemoteResult<{ status: MobileRemoteStatus }>>('mobileRemote:saveRendezvous', 1),
    createInvite: forward<[endpoint?: string], MobileRemoteResult<{ invite: MobilePairingInvite; status: MobileRemoteStatus }>>('mobileRemote:createInvite', 1),
    cancelInvite: forward<[id: string], MobileRemoteResult<{ status: MobileRemoteStatus }>>('mobileRemote:cancelInvite', 1),
    revoke: forward<[id: string], MobileRemoteResult<{ status: MobileRemoteStatus }>>('mobileRemote:revoke', 1)
  },
  webAccess: {
    status: noArgs<WebAccessStatusInfo>('webAccess:status'),
    rotate: noArgs<{
      ok: boolean;
      status?: WebAccessStatusInfo;
      error?: string;
    }>('webAccess:rotate'),
    /** T3.2：重新生成 webhook 触发 token（旧 hook 地址失效） */
    rotateHook: noArgs<{
      ok: boolean;
      status?: WebAccessStatusInfo;
      error?: string;
    }>('webAccess:rotateHook'),
    /** T3.2：设置/清除 GitHub 签名密钥（空串 = 关闭签名校验） */
    setHookSecret: forward<[secret: string], {
      ok: boolean;
      status?: WebAccessStatusInfo;
      error?: string;
    }>('webAccess:setHookSecret', 1)
  },
  messaging: {
    status: noArgs<import('../shared/messaging').MessagingStatus>('messaging:status'),
    call: forward<[channel: string, method: string, payload: unknown, requestId?: string], import('../shared/messaging').MessagingRpcResult>('messaging:call', 4),
    cancel: forward<[requestId: string], { ok: boolean }>('messaging:cancel', 1)
  },
  catalog: {
    get: noArgs<CapabilityCatalogInfo>('catalog:get')
  },
  capabilities: {
    get: noArgs<CapabilitiesView>('capabilities:get')
  },
  processMonitor: {
    snapshot: noArgs<ProcessMonitorSnapshot>('processMonitor:snapshot'),
    capture: noArgs<ProcessMonitorSnapshot>('processMonitor:capture'),
    cpuProfile: (pid: number, durationMs = 3000): Promise<ProcessMonitorProfileResult> =>
      ipcRenderer.invoke('processMonitor:cpuProfile', { pid, durationMs }),
    cpuStart: (pid: number): Promise<ProcessMonitorCpuStartResult> =>
      ipcRenderer.invoke('processMonitor:cpuStart', { pid }),
    cpuStop: (pid: number): Promise<ProcessMonitorProfileResult> =>
      ipcRenderer.invoke('processMonitor:cpuStop', { pid }),
    heapSnapshot: (pid: number): Promise<ProcessMonitorProfileResult> =>
      ipcRenderer.invoke('processMonitor:heapSnapshot', { pid }),
    openArtifact: (path: string): Promise<{ ok: true } | { ok: false; error: string }> =>
      ipcRenderer.invoke('processMonitor:openArtifact', { path })
  },
  runtimes: {
    list: noArgs<AgentRuntimeEntry[]>('runtimes:list'),
    register: forward<[manifest: RegisterRuntimeManifestArgs], RuntimeMutationResult>('runtimes:register', 1),
    availability: (force?: boolean): Promise<import('../shared/runtimeAvailability').RuntimeAvailabilitySnapshot> => ipcRenderer.invoke('runtimes:availability', force === true),
    npmStatus: forward<[id: string], RuntimeNpmSnapshot>('runtimes:npmStatus', 1),
    npmApply: forward<[request: RuntimeNpmRequest], RuntimeNpmSnapshot>('runtimes:npmApply', 1),
    get: forward<[id: string], AgentRuntimeDetail>('runtimes:get', 1),
    update: forward<[args: UpdateRuntimeArgs], RuntimeMutationResult>('runtimes:update', 1),
    remove: forward<[id: string], RuntimeMutationResult>('runtimes:remove', 1),
    restoreBuiltins: forward<[ids?: string[]], RuntimeMutationResult>('runtimes:restoreBuiltins', 1),
    clearDetectHooks: noArgs<{
      ok: boolean;
      cancelled?: boolean;
      removed?: number;
      files?: string[];
      error?: string;
    }>('runtimes:clearDetectHooks'),
    preflight: (...args: Parameters<typeof preflightPayload>): Promise<RuntimePreflightReply> =>
      ipcRenderer.invoke(invokeChannels['runtimes.preflight'], preflightPayload(...args)),
    setExternalPiExecutable: forward<[args: { id: 'pi-external' | 'omp'; executable: string }], { ok: true; externalPi?: AppConfig['externalPi'] } | { ok: false; error: string }>('runtimes:setExternalPiExecutable', 1),
    setExternalHarnessExecutable: forward<[args: { id: 'muse-gui' | 'zcode-gui'; executable: string }], { ok: true; externalHarness?: AppConfig['externalHarness'] } | { ok: false; error: string }>('runtimes:setExternalHarnessExecutable', 1),
  },
  workspaces: {
    replyClosePrepare: (requestId: string, payload: { ok: true } | { ok: false; error: string }) => ipcRenderer.send(`workspace:close-prepare:${requestId}`, payload),
    replyCloseFinish: (requestId: string, payload: { ok: true } | { ok: false; error: string }) => ipcRenderer.send(`workspace:close-finish:${requestId}`, payload),
    getWorktreePreparation: forward<[workspaceId: string], WorktreePreparationSnapshot>('workspaces:getWorktreePreparation', 1),
    saveWorktreePreparation: forward<[input: WorktreePreparationUpdate], WorktreePreparationSnapshot>('workspaces:saveWorktreePreparation', 1),
    list: noArgs<{ workspaces: WorkspaceInfo[]; activeWorkspaceId: string; recommendedRoot: string; recommendedName: string; }>('workspaces:list'),
    pickDir: forward<[multiple?: boolean], { ok: boolean; path?: string; paths?: string[]; message?: string; }>('workspaces:pickDir', 1),
    open: forward<[arg?: string | WorkspaceOpenOptions], WorkspaceSwitchResult>('workspaces:open', 1),
    switch: forward<[id: string, opts?: import('../shared/types').WorkspaceSwitchOptions], WorkspaceSwitchResult>('workspaces:switch', 2),
    update: forward<[id: string, opts: WorkspaceUpdateOptions], WorkspaceSwitchResult>('workspaces:update', 2),
    close: forward<[id: string], WorkspaceSwitchResult>('workspaces:close', 1),
    listFiles: forward<[workspaceId?: string, query?: string, requestId?: string, options?: { rootId?: string }], { files: WorkspaceFileEntry[]; directory?: WorkspaceFileEntry } & Partial<WorkspaceQueryResult<WorkspaceListedFile>>>('workspace:listFiles', 4)
  },
  workspaceBookmarks: {
    read: forward<[workspaceId: string], WorkspaceBookmarksResult>('workspaceBookmarks:read', 1),
    peek: forward<[workspaceId: string], WorkspaceBookmarksResult>('workspaceBookmarks:peek', 1),
    change: forward<[workspaceId: string, change: BookmarkChange], WorkspaceBookmarksResult>('workspaceBookmarks:change', 2)
  },
  workspaceFile: {
    get: noArgs<WorkspaceFileGetResult>('workspaceFile:get'),
    getForWorkspace: forward<[workspaceId: string], WorkspaceFileGetResult>(invokeChannels['workspaceFile.getForWorkspace'], 1),
    patch: forward<[partial: Partial<WorkspaceFileConfig>, workspaceId: string], WorkspaceFilePatchResult>('workspaceFile:patch', 2)
  },
  memoryCurator: {
    setArchived: forward<[workspaceId:string, candidateId:string, archived:boolean], {changed:boolean}>('memoryCurator:setArchived', 3),
    inspect: forward<[workspaceId:string, input?:MemoryCuratorQueueQuery], MemoryCuratorQueuePage>('memoryCurator:inspect', 2),
    state: forward<[workspaceId:string], MemoryCuratorSnapshot>('memoryCurator:state', 1),
    send: forward<[workspaceId:string, text:string], {accepted:boolean}>('memoryCurator:send', 2),
    setPaused: forward<[workspaceId:string, paused:boolean], MemoryCuratorSnapshot>('memoryCurator:setPaused', 2),
    clear: forward<[workspaceId:string], MemoryCuratorSnapshot>('memoryCurator:clear', 1),
    onChanged: (listener:(snapshot:MemoryCuratorSnapshot)=>void):(()=>void) => {
      const wrapped=(_event:unknown,snapshot:MemoryCuratorSnapshot)=>listener(snapshot);
      ipcRenderer.on('memoryCurator:changed',wrapped);
      return ()=>ipcRenderer.removeListener('memoryCurator:changed',wrapped);
    }
  },
  knowledge: {
    maintenance: forward<[workspaceId:string, input:KnowledgeMaintenanceInput], KnowledgeMaintenanceResult>('knowledge:maintenance', 2),
    historySources: forward<[workspaceId:string], KnowledgeHistorySource[]>('knowledge:historySources', 1),
    history: (workspaceId:string,input:Parameters<KnowledgeApi['history']>[0]):ReturnType<KnowledgeApi['history']> => ipcRenderer.invoke('knowledge:history',workspaceId,input),
    govern: forward<[workspaceId:string, input:Parameters<KnowledgeApi['govern']>[0]], KnowledgeGovernanceReceipt>('knowledge:govern', 2),
    undoGovernance: forward<[workspaceId:string, input:Parameters<KnowledgeApi['undoGovernance']>[0]], void>('knowledge:undoGovernance', 2),
    create: forward<[workspaceId:string, input:Parameters<KnowledgeApi['create']>[0]], KnowledgeWriteResult>('knowledge:create', 2),
    process: forward<[workspaceId:string], void>('knowledge:process', 1),
    restore: forward<[workspaceId:string, input:Parameters<KnowledgeApi['restore']>[0]], KnowledgeRecord>('knowledge:restore', 2),
    list: forward<[workspaceId:string, input?:KnowledgeListQuery], KnowledgeSnapshot>('knowledge:list', 2),
    search: forward<[workspaceId:string, input:KnowledgeQuery], KnowledgeHit[]>('knowledge:search', 2),
    decide: forward<[workspaceId:string, input:Parameters<KnowledgeApi['decide']>[0]], KnowledgeRecord>('knowledge:decide', 2),
    revise: forward<[workspaceId:string, input:Parameters<KnowledgeApi['revise']>[0]], KnowledgeRecord>('knowledge:revise', 2),
    confirm: forward<[workspaceId:string, input:Parameters<KnowledgeApi['confirm']>[0]], KnowledgeRecord>('knowledge:confirm', 2),
    promoteHost: forward<[workspaceId:string, input:Parameters<KnowledgeApi['promoteHost']>[0]], KnowledgeRecord>('knowledge:promoteHost', 2),
    supersede: forward<[workspaceId:string, input:Parameters<KnowledgeApi['supersede']>[0]], KnowledgeRecord>('knowledge:supersede', 2),
    evidence: forward<[workspaceId:string, input:Parameters<KnowledgeApi['evidence']>[0]], KnowledgeEvidenceView>('knowledge:evidence', 2)
  },
  // X4-F06：memory:get/saveEntry/forget/restore 已随死组件树（MemoryPanel/
  // MemoryCenterTabs）一并删除——主进程 registerMemoryIpc 从未接线（见
  // src/main/ipc/memory.ts 头注，D10 记忆主链裁定）
  memoryCenter: {
    // X4-F06：保留 6 个已注册通道 + 4 个 MemoryOverview 活调用通道（X4-F01/D10）；
    // 其余 15 个无注册、死树独占的死暴露已删
    log: noArgs<MemoryCenterLogResult>('memoryCenter:log'),
    recycle: noArgs<MemoryCenterRecycleResult>('memoryCenter:recycle'),
    badge: noArgs<MemoryCenterBadgeResult>('memoryCenter:badge'),
    intents: noArgs<MemoryCenterIntentsResult>('memoryCenter:intents'),
    intentCancel: forward<[id: number], MemoryCenterIntentMutateResult>('memoryCenter:intentCancel', 1),
    intentRearm: forward<[id: number], MemoryCenterIntentMutateResult>('memoryCenter:intentRearm', 1),
    events: forward<[opts?: MemoryCenterEventsOptions], MemoryCenterEventsResult>('memoryCenter:events', 1),
    stagingList: forward<[opts?: { ttlDays?: number; }], MemoryCenterStagingResult>('memoryCenter:stagingList', 1)
  },
  fs: {
    openFile: forward<[ref: WorkspaceFileRef, viewId: string], ActionReply>('fs:openFile', 2),
    closeFile: forward<[viewId: string], { ok: boolean; }>('fs:closeFile', 1),
    openBrowserPreview: forward<[ref: WorkspaceFileRef], ActionReply>('fs:openBrowserPreview', 1),
    createPreview: forward<[ref: WorkspaceFileRef], { ok: boolean; token?: string; path?: string; error?: string; }>('fs:createPreview', 1),
    releasePreview: forward<[token: string], { ok: boolean; }>('fs:releasePreview', 1),
    listFiles: forward<[workspaceId: string, opts?: WorkspaceQueryOptions], WorkspaceQueryResult<WorkspaceListedFile>>('fs:listFiles', 2),
    searchFiles: forward<[workspaceId: string, opts: WorkspaceQueryOptions], WorkspaceQueryResult<WorkspaceSearchHit>>('fs:searchFiles', 2),
    cancelQuery: forward<[workspaceId: string, requestId: string], { cancelled: boolean; }>('fs:cancelQuery', 2),
    refreshWatch: forward<[workspaceId: string, rootId: string], ActionReply>('fs:refreshWatch', 2),
    resolveRef: forward<[workspaceId: string, filePath: string], { ok: true; fileRef: WorkspaceFileRef; } | { ok: false; error: string; reason?: string; }>('fs:resolveRef', 2),
    listDirRef: forward<[ref: WorkspaceFileRef], { entries: FsDirEntry[]; error?: string; watchError?: string; }>('fs:listDir', 1),
    listTreeDirRef: forward<[ref: WorkspaceFileRef], { entries: FsDirEntry[]; error?: string; watchError?: string; }>('fs:listTreeDir', 1),
    listTreeDir: forward<[workspaceId: string | undefined, dirRel?: string], { entries: FsDirEntry[]; error?: string; watchError?: string; }>('fs:listTreeDir', 2),
    readTextRef: forward<[ref: WorkspaceFileRef], FsReadResult>('fs:readText', 1),
    writeTextRef: (ref: WorkspaceFileRef, content: string, expectedMtimeMs?: number | null): Promise<FsWriteResult> =>
      ipcRenderer.invoke('fs:writeText', ref, ref.relativePath, content, expectedMtimeMs ?? null),
    removeRef: forward<[ref: WorkspaceFileRef], FsWriteResult>('fs:remove', 1),
    statRef: forward<[ref: WorkspaceFileRef], FsStatResult>('fs:stat', 1),
    listDir: forward<[workspaceId: string | undefined, dirRel?: string], { entries: FsDirEntry[]; error?: string; watchError?: string; }>('fs:listDir', 2),
    readText: forward<[workspaceId: string | undefined, filePath: string], FsReadResult>('fs:readText', 2),
    /** 工作区外文件的只读预览（绝对路径；无写通道） */
    readExternal: forward<[absPath: string], FsReadResult>('fs:readExternal', 1),
    writeText: (
      workspaceId: string | undefined,
      filePath: string,
      content: string,
      expectedMtimeMs?: number | null
    ): Promise<FsWriteResult> =>
      ipcRenderer.invoke('fs:writeText', workspaceId, filePath, content, expectedMtimeMs ?? null),
    remove: forward<[workspaceId: string | undefined, filePath: string], FsWriteResult>('fs:remove', 2),
    stat: forward<[workspaceId: string | undefined, filePath: string], FsStatResult>('fs:stat', 2),
    listPaths: forward<[workspaceId: string | undefined, opts?: FsListPathsOptions], { paths: string[]; error?: string; }>('fs:listPaths', 2),
    searchText: forward<[workspaceId: string | undefined, opts: FsSearchTextOptions], { hits: FsSearchHit[]; error?: string; }>('fs:searchText', 2)
  },
  git: {
    invokeScoped: <M extends keyof GitScopedOperations>(scope: GitOperationScope, method: M, ...args: Parameters<GitScopedOperations[M]>): ReturnType<GitScopedOperations[M]> =>
      ipcRenderer.invoke('git:invokeScoped', scope, method, args) as ReturnType<GitScopedOperations[M]>,
    listRepos: forward<[forceRescan?: boolean, requestedPaths?: string[], workspaceId?: string], GitRepoSummary[]>('git:listRepos', 3),
    listReposDetailed: forward<[forceRescan?: boolean, requestedPaths?: string[], workspaceId?: string], GitRepoListResult>('git:listReposDetailed', 3),
    listRepoLocations: forward<[forceRescan?: boolean, workspaceId?: string, requestedPaths?: string[]], GitRepoLocationListResult>('git:listRepoLocations', 3),
    status: forward<[repoPath: string], GitRepoStatus>('git:status', 1),
    log: forward<[repoPath: string, skip?: number, limit?: number, ref?: string], GitLogPage>('git:log', 4),
    diff: forward<[repoPath: string, filePath: string, staged?: boolean, untracked?: boolean], GitDiffResult>('git:diff', 4),
    commitFiles: forward<[repoPath: string, sha: string], GitCommitFilesResult>('git:commitFiles', 2),
    commitDiff: forward<[repoPath: string, sha: string, filePath: string], GitCommitDiffResult>('git:commitDiff', 3),
    stage: forward<[repoPath: string, paths: string[]], GitActionResult>('git:stage', 2),
    unstage: forward<[repoPath: string, paths: string[]], GitActionResult>('git:unstage', 2),
    discard: forward<[repoPath: string, paths: string[], mode?: GitDiscardMode], GitActionResult>('git:discard', 3),
    stageAll: forward<[repoPath: string], GitActionResult>('git:stageAll', 1),
    commit: forward<[repoPath: string, message: string], GitActionResult>('git:commit', 2),
    fetch: forward<[repoPath: string], GitActionResult>('git:fetch', 1),
    pull: forward<[repoPath: string], GitActionResult>('git:pull', 1),
    push: (repoPath: string, publish?: GitPublishBranchRequest): Promise<GitActionResult> =>
      ipcRenderer.invoke('git:push', repoPath, ...(publish ? [publish] : [])),
    /** 推送指定分支并建上游（开 PR 专用；worktree 分支通常无 upstream） */
    pushBranch: forward<[repoPath: string, branch: string], GitActionResult>('git:pushBranch', 2),
    // X4-F06：git:addRepo / git:removeRepo 死暴露已删（渲染层零调用、主进程无注册）
    initRepo: forward<[dirPath?: string], GitAddRepoResult>('git:initRepo', 1),
    workspaceRoot: noArgs<{ path: string; workspaceId: string; }>('git:workspaceRoot'),
    listBranches: forward<[repoPath: string], GitBranchList>('git:listBranches', 1),
    checkout: forward<[repoPath: string, req: GitCheckoutRequest], GitActionResult>('git:checkout', 2),
    worktreeList: forward<[repoPath: string], GitWorktreeInfo[]>('git:worktreeList', 1),
    worktreeAdd: forward<[repoPath: string, args: { dirName: string; newBranch?: string; branch?: string; baseRef?: string; }], GitWorktreeAddResult>('git:worktreeAdd', 2),
    worktreeRemove: forward<[worktreePath: string, force?: boolean], GitActionResult>('git:worktreeRemove', 2),
    adoptPreview: forward<[worktreePath: string], GitAdoptPreviewResult>('git:adoptPreview', 1),
    adoptHunks: forward<[worktreePath: string, keys: GitAdoptHunkKey[]], GitAdoptHunksResult>('git:adoptHunks', 2)
  },
  pr: {
    appSetup: (...args) => ipcRenderer.invoke('pr:appSetup', ...args),
    configureApp: (...args) => ipcRenderer.invoke('pr:configureApp', ...args),
    connection: (...args) => ipcRenderer.invoke('pr:connection', ...args),
    authorize: (...args) => ipcRenderer.invoke('pr:authorize', ...args),
    disconnect: (...args) => ipcRenderer.invoke('pr:disconnect', ...args),
    repository: (...args) => ipcRenderer.invoke('pr:repository', ...args),
    list: (...args) => ipcRenderer.invoke('pr:list', ...args),
    detail: (...args) => ipcRenderer.invoke('pr:detail', ...args),
    files: (...args) => ipcRenderer.invoke('pr:files', ...args),
    threads: (...args) => ipcRenderer.invoke('pr:threads', ...args),
    create: (...args) => ipcRenderer.invoke('pr:create', ...args),
    forward: (...args) => ipcRenderer.invoke('pr:forward', ...args),
    draft: (...args) => ipcRenderer.invoke('pr:draft', ...args),
    publish: (...args) => ipcRenderer.invoke('pr:publish', ...args),
    setAutoReview: (...args) => ipcRenderer.invoke('pr:setAutoReview', ...args),
  } satisfies PrApi,
  app: {
    quit: () => ipcRenderer.invoke('app:quit'),
    version: noArgs<string>('app:version'),
    /** 等主进程后台启动链完成（IPC 全部注册后 resolve），渲染层水合前 await */
    bootWait: noArgs<BootResult>('app:boot:wait'),
    /** 启动失败页自救：重启应用 / 打开日志目录（这两条早于启动链注册） */
    relaunch: noArgs<void>('app:relaunch'),
    logDir: noArgs<string>('app:log-dir'),
    edit: (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll') =>
      ipcRenderer.invoke('app:edit', action),
    runSystemShortcut: forward<[id: string], ActionReply>('app:runSystemShortcut', 1),
    /** 跟随当前主题的窗口底/标题栏色（renderer/theme.ts 应用主题时同步下发） */
    setChromeTheme: forward<[colors: { panel: string; ink: string; appearance?: 'dark' | 'light'; }], { ok: boolean; material?: 'mica' | 'vibrancy' | 'solid'; }>('app:setChromeTheme', 1),
    /** 自定义壁纸：系统选图并复制进 userData/backdrops/，返回落盘路径 */
    pickWallpaper: noArgs<{ ok: true; path: string; } | { ok: false; canceled?: boolean; error?: string; }>('app:pickWallpaper'),
    captureRect: forward<[rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    }], string | null>('app:captureRect', 1),
    reportRendererError: forward<[payload: {
      label: string;
      message: string;
      stack?: string;
      componentStack?: string;
    }], { ok: boolean; }>('app:report-renderer-error', 1)
  },
  workbench: {
    panelAppearance: forward<[input: { token: string; appearance: Record<string, unknown> }], void>('workbench:panelAppearance', 1),
    panelPlacement: forward<[input: { token: string; placement: 'center' | 'left' | 'right' | 'window' }], void>('workbench:panelPlacement', 1),
    navigation: noArgs<ExtensionNavigationSnapshot>('workbench:navigation'),
    saveNavigation: forward<[input: ExtensionNavigationSnapshot], ExtensionNavigationSnapshot>('workbench:saveNavigation', 1)
  },
  extensionSurface: {
    openExtension: forward<[input: { workspaceId: string; extensionId: string; scope?: 'global' | 'project'; surfaceId?: string; sourceRootId?: string; mcpTrust?: 'trusted-once' | 'trusted-persistent' }], Record<string, unknown>>('extensionSurface:open', 1),
    call: forward<[input: import('../shared/extensions').ExtensionPanelCallInput], unknown>('extensionSurface:call', 1),
    reloadExtension: forward<[token: string], Record<string, unknown>>('extensionSurface:reload', 1),
    closeExtension: forward<[token: string], void>('extensionSurface:close', 1)
  },
  extensions: {
    snapshot: forward<[workspaceId: string], ExtensionManagementSnapshot>('extensions:snapshot', 1),
    preserveTransaction: forward<[input: { workspaceId: string; id: string }], ExtensionTransactionPreserveResult>('extensions:preserveTransaction', 1),
    selectProject: forward<[input: { workspaceId: string; sourceRootId: string }], ExtensionManagementSnapshot>('extensions:selectProject', 1),
    setEnabled: forward<[input: { workspaceId: string; sourceRootId: string; selectionRevision: number; scope: 'global' | 'project'; extensionId: string; enabled: boolean }], ExtensionManagementSnapshot>('extensions:setEnabled', 1),
    setEnabledAll: forward<[input: { workspaceId: string; extensionId: string; enabled: boolean }], { ok: true }>('extensions:setEnabledAll', 1),
    uninstallGlobal: forward<[input: { workspaceId: string; extensionId: string; fingerprint: string }], void>('extensions:uninstallGlobal', 1),
    toolbar: forward<[workspaceId: string], { workspaceId: string; sourceRootId: string; selectionRevision: number; items: ExtensionToolbarItem[] }>('extensions:toolbar', 1),
    runToolbar: forward<[input: { workspaceId: string; sourceRootId: string; selectionRevision: number; extensionId: string; menuId?: string; scope?: 'global' | 'project' }], ExtensionToolbarRunResult>('extensions:runToolbar', 1)
  },
  extensionCatalog: {
    catalog: noArgs<{ packages: Array<{ extensionId: string; name: string; surfaceKind: 'toolbar' | 'sidebar'; directory: string; fingerprint: string; version?: string; enabled: boolean }>; scan: Array<{ extensionId: string; error: string }> }>('extensionCatalog:catalog'),
    setEnabled: forward<[input: { scope: 'global' | 'project'; extensionId: string; enabled: boolean; workspaceId?: string; sourceRootId?: string }], { scope: 'global' | 'project'; extensionId: string; enabled: boolean }>('extensionCatalog:setEnabled', 1),
    installLocal: noArgs<{ canceled: true } | { extensionId: string }>('extensionCatalog:installLocal')
  },
  extensionPublishing: {
    connection: () => ipcRenderer.invoke('extensionPublishing:connection'),
    startLocal: () => ipcRenderer.invoke('extensionPublishing:startLocal'),
    stopLocal: () => ipcRenderer.invoke('extensionPublishing:stopLocal'),
    session: () => ipcRenderer.invoke('extensionPublishing:session'),
    signIn: () => ipcRenderer.invoke('extensionPublishing:signIn'),
    authorizeRepository: () => ipcRenderer.invoke('extensionPublishing:authorizeRepository'),
    mine: () => ipcRenderer.invoke('extensionPublishing:mine'),
    submit: (id, repo) => ipcRenderer.invoke('extensionPublishing:submit', id, repo),
    queue: () => ipcRenderer.invoke('extensionPublishing:queue'),
    review: id => ipcRenderer.invoke('extensionPublishing:review', id),
    trial: id => ipcRenderer.invoke('extensionPublishing:trial', id),
    decide: (id, decision, reason) => ipcRenderer.invoke('extensionPublishing:decide', id, decision, reason),
    previewTarget: () => ipcRenderer.invoke('extensionPublishing:previewTarget'),
  } satisfies import('../shared/extensionPublishing').ExtensionPublishingApi as import('../shared/extensionPublishing').ExtensionPublishingApi,
  extensionCenter: {
    list: (...args: Parameters<typeof extensionRefreshFlag>): Promise<ExtensionCenterListing> =>
      ipcRenderer.invoke(invokeChannels['extensionCenter.list'], extensionRefreshFlag(...args)),
    install: (...args: Parameters<typeof extensionPackagePayload>): Promise<ExtensionCenterInstallResult> =>
      ipcRenderer.invoke(invokeChannels['extensionCenter.install'], extensionPackagePayload(...args)),
    uninstall: (...args: Parameters<typeof extensionPackagePayload>): Promise<ExtensionCenterUninstallResult> =>
      ipcRenderer.invoke(invokeChannels['extensionCenter.uninstall'], extensionPackagePayload(...args))
  },
  themes: {
    list: noArgs<ThemeListView>('themes:list'),
    get: forward<[id: string], { ok: true; theme: WorkbenchTheme; } | { ok: false; error: string; }>('themes:get', 1),
    create: forward<[name: string], { ok: true; theme: WorkbenchTheme; } | { ok: false; error: string; }>('themes:create', 1),
    save: forward<[theme: WorkbenchTheme], { ok: true; theme: WorkbenchTheme; } | { ok: false; errors: string[]; }>('themes:save', 1),
    remove: forward<[id: string], ActionReply>('themes:remove', 1),
    activate: forward<[id: string, opts?: { scope?: 'global' | 'workspace'; workspaceId?: string; followGlobal?: boolean; }], { ok: boolean; error?: string; scope?: 'global' | 'workspace'; }>('themes:activate', 2),
    revealDir: noArgs<string>('themes:revealDir')
  },
  confirmRespond: (
    requestId: string,
    confirmed: boolean,
    cancelledBy?: ConfirmCancelledBy,
    decision?: { kind?: string; scope?: string; freeText?: string; }
  ) => {
    ipcRenderer.send(`ui:confirm:${requestId}`, {
      confirmed,
      cancelledBy,
      ...(decision?.kind ? { kind: decision.kind } : {}),
      ...(decision?.scope ? { scope: decision.scope } : {}),
      ...(decision?.freeText ? { freeText: decision.freeText } : {})
    });
  },
  dialogRespond: (
    requestId: string,
    response: { cancelled: true; } | { cancelled: false; value: string | string[]; }
  ) => {
    ipcRenderer.send(`ui:dialog:${requestId}`, response);
  },
  mailPresentation: {
    setViewport: forward<[viewportId: string, mailboxId: string, active: boolean], import('../shared/mailActivity').MailPresentationResult>('mailPresentation:viewport', 3),
    depart: forward<[viewportId: string, requestIds: string[]], import('../shared/mailActivity').MailPresentationResult>('mailPresentation:depart', 2)
  },
  terminal: {
    replyCapture: (
      requestId: string,
      payload: { ok: true; dataUrl: string; } | { ok: false; error: string; }
    ) => {
      ipcRenderer.send(`terminal:capture:${requestId}`, payload);
    }
  },
  panel: {
    replySnapshot: (requestId: string, payload: PanelSnapshotResponse) => {
      ipcRenderer.send(`panel:snapshot:${requestId}`, payload);
    },
    replyOpenContent: (requestId: string, payload: PanelOpenResponse) => {
      ipcRenderer.send(`panel:open-content:${requestId}`, payload);
    },
    replyCloseTab: (requestId: string, payload: PanelCloseResponse) => {
      ipcRenderer.send(`panel:close-tab:${requestId}`, payload);
    },
    replyFocusTab: (requestId: string, payload: PanelFocusResponse) => {
      ipcRenderer.send(`panel:focus-tab:${requestId}`, payload);
    },
    replyFocusAxis: (requestId: string, payload: PanelAxisFocusResponse) => {
      ipcRenderer.send(`panel:focus-axis:${requestId}`, payload);
    },
    replyFocusCenter: (requestId: string, payload: PanelCenterFocusResponse) => {
      ipcRenderer.send(`panel:focus-center:${requestId}`, payload);
    },
    replyCloseCenter: (requestId: string, payload: PanelCenterCloseResponse) => {
      ipcRenderer.send(`panel:close-center:${requestId}`, payload);
    },
    replyRightLayout: (requestId: string, payload: PanelRightLayoutResponse) => {
      ipcRenderer.send(`panel:right-layout:${requestId}`, payload);
    },
    replySplit: (requestId: string, payload: PanelSplitResponse) => {
      ipcRenderer.send(`panel:split:${requestId}`, payload);
    }
  },
  captures: {
    readPreview: forward<[absPath: string], { ok: true; dataUrl: string; } | { ok: false; error: string; }>('captures:readPreview', 1)
  },
  sandbox: {
    getInfo: noArgs<SandboxInfo>('sandbox:getInfo'),
    save: noArgs<{ ok: boolean; message?: string; }>('sandbox:save'),
    reset: forward<[opts?: {
      cleanWorkspaces?: boolean;
      cleanUserData?: boolean;
    }], { ok: boolean; message?: string; }>('sandbox:reset', 1),
    openDir: noArgs<ActionReply>('sandbox:openDir')
  },
  updater: {
    getState: noArgs<UpdaterStatus>('updater:getState'),
    /** 手动检查更新；结果经 updater:status 事件/再拉一次 getState 获取 */
    check: noArgs<UpdaterStatus>('updater:check'),
    setChannel: forward<[channel: UpdateChannel], boolean>('updater:setChannel', 1),
    /** 静默安装已下载的更新并自启（仅 downloaded 态有效） */
    install: noArgs<{ ok: boolean; }>('updater:install'),
    /** 打开已下载安装包所在文件夹（自动安装失败的手动兜底） */
    revealInstaller: noArgs<boolean>('updater:revealInstaller')
  },
  on: <K extends IpcEventChannel>(
    channel: K,
    listener: (payload: IpcEventMap[K]) => void
  ): (() => void) => {
    if (!(IPC_EVENT_CHANNELS as readonly string[]).includes(channel)) {
      throw new Error(`未知事件频道: ${channel}`);
    }
    return subscribeIpcEvent(channel, listener);
  }
};

export type WorkbenchApi = typeof api;

contextBridge.exposeInMainWorld('api', api);
if (process.argv.includes('--muster-demo-record') && process.isMainFrame) {
  contextBridge.exposeInMainWorld('demoRecording', {
    start: () => ipcRenderer.sendSync('demo:recordStart'),
    append: (id: string, events: import('../shared/demoReplay').DemoVisualEvent[]) => ipcRenderer.sendSync('demo:recordBatch', id, events),
    surface: (id, rect) => ipcRenderer.invoke('demo:surface', id, rect)
  } satisfies import('../shared/demoReplay').DemoRecordingBridge);
}
