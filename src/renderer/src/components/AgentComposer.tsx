import { usePendingDecision } from '../hooks/usePendingDecision';
import { composerFileReference, composerSkillReference } from '../../../shared/noteAnnotations';
import { ErrorTip } from './ErrorTip';
import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GuiWorkerMode } from '../../../shared/types';
import type { Props } from './agentComposer/composerTypes';
import {
  MODE_META,
  NO_QUEUED_ITEMS,
  deriveContextUsage,
  type MenuKind
} from './agentComposer/composerHelpers';
import { removeQuickPhrase } from '../../../shared/composerTools';
import { setLastFocusedDraftBucket } from './agentComposer/focusBucket';
import { useComposerImages } from './agentComposer/useComposerImages';
import { notifyComposerError } from './agentComposer/composerNotice';
import { useTosendQueue } from './agentComposer/useTosendQueue';
import { useComposerDraft } from './agentComposer/useComposerDraft';
import { useQuickInputPhrases } from './agentComposer/useQuickInputPhrases';
import { useComposerMenus } from './agentComposer/useComposerMenus';
import { useComposerSlashMenu } from './agentComposer/useComposerSlashMenu';
import { useComposerCommands } from './agentComposer/useComposerCommands';
import { useComposerSessionActions } from './agentComposer/useComposerSessionActions';
import { useSessionStore, useWorkspaceStore, useUiActionsStore } from '../store';
import { isWebGateway } from '../webGatewayEnvironment';
import { useComposerSubmit } from './agentComposer/useComposerSubmit';
import { useComposerModelMention } from './agentComposer/useComposerModelMention';
import { WorkerTargetDialog } from './workerRouting/WorkerTargetDialog';
import { hasWorkerModelMentions, serializeWorkerModelMentions, summarizeWorkerModelMentions } from '../../../shared/workerModelMention';
import { composerObjectReferences, encodeComposerObjectReference, summarizeComposerObjectReferences } from '../../../shared/composerObjectReferences';
import { validateComposerObjectReference, navigateComposerObjectReference } from './agentComposer/composerObjectNavigation';
import { getChatCapabilities, isChatRuntimeId } from '../../../shared/agentRuntimeCapabilities';
import { useComposerInsertions } from './agentComposer/useComposerInsertions';
import { ComposerEditable, type ComposerEditableHandle } from './ComposerEditable';
import { QueueSendPanel } from './QueueSendPanel';
import { BgTasksArea } from '../agentChat/BgTasksArea';
import { ComposerFlyout } from './agentComposer/ComposerFlyout';
import { useDismissOnOutsideClick } from '../hooks/useDismissOnOutsideClick';
import { ComposerTriggerMenu } from './agentComposer/ComposerTriggerMenu';
import { ComposerQuickInputPanel } from './agentComposer/ComposerQuickInputPanel';
import { ComposerAttachBar, ComposerCommandChip } from './agentComposer/ComposerAttachBar';
import { ComposerDraftCapsules } from './agentComposer/ComposerDraftCapsules';
import { ComposerToolbarLeft } from './agentComposer/ComposerToolbarLeft';
import { ComposerContextUsage } from './agentComposer/ComposerContextUsage';
import { ComposerModelCluster } from './agentComposer/ComposerModelCluster';
import { ComposerSendButtons } from './agentComposer/ComposerSendButtons';
import { SteerFallbackDialog } from './agentComposer/SteerFallbackDialog';
import { ComposerReplySuggestions } from './agentComposer/ComposerReplySuggestions';
import { useReplySuggestions } from './agentComposer/useReplySuggestions';
import { MOTION, usePresenceValue } from './motion';

/**
 * AgentComposer 编排壳：状态钩子装配 + 余量 JSX（对外导出与行为契约不变）。
 * 实现体按输入框职责区块拆在同目录 agentComposer/：composerTypes/composerHelpers
 * （类型与纯函数）+ 8 个状态钩子 + 8 个纯展示组件；详见 docs/features/composer-rich-input.md。
 */
export { getLastFocusedDraftBucket } from './agentComposer/focusBucket';
export type { ComposerPreset, ComposerPresetItem } from './agentComposer/composerTypes';

function AgentComposerInner({
  workspaceId, sessionId, creation,
  workerRoutingScope,
  reminders,
  requestRecordingShortcut,
  nativeSettings,
  permissionConfiguration,
  busy,
  schedulerBackground,
  disabled,
  placeholder,
  interactionActive = true,
  replySuggestions,
  reserveReplySuggestions = false,
  pendingQuestion,
  onClearReplySuggestions,
  bgTasks,
  pendingInsert,
  onPendingInsertConsumed,
  queuedItems,
  onCancelQueued,
  onSendNow,
  resolveSendNowText,
  onSendNowFallback,
  onEditQueued,
  onReorderQueued,
  onSend,
  getQueuedImages,
  onValueChange,
  prepareManualDraft,
  restoreManualDraft,
  onSendResolved,
  onSendNowResolved,
  noteTokens,
  onNoteTokenClick,
  onNoteTokenDelete,
  onStop,
  onClear,
  onCompact,
  onRecordRequests,
  onLocalCommand,
  mode = 'default',
  modeOrder,
  modeChipLabels,
  modeDescriptions,
  modeDisabled,
  modeSwitchLocked = false,
  modeSwitchLockedTitle,
  onModeChange,
  preset,
  draftKey,
  allowImages = true,
  plusMenu = false,
  extensionTask,
  extensionSkillNames,
  surfaceKind,
  harnessId,
  skillTarget,
  engineSlashCommands,
  chatStatus
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { sessions } = useSessionStore();
  const { workspaces } = useWorkspaceStore();
  const { requestOpenWorkspaceFile, requestShowWorkspace } = useUiActionsStore();
  const receiverRuntime = sessions.find(s => s.id === sessionId)?.runtime;
  const objectsAvailable = !creation && !isWebGateway() && (surfaceKind === 'dispatch' || !!receiverRuntime &&
    (!isChatRuntimeId(receiverRuntime) || getChatCapabilities(receiverRuntime).hostToolsAvailable !== false));
  const sessionActions = useComposerSessionActions({ workspaceId, sessionId, sessions,
    workCommands: surfaceKind === 'gui-session' ? 'gui' : undefined,
    enabled: !creation && interactionActive && !disabled && !isWebGateway() && (!!sessionId || surfaceKind === 'dispatch') });
  const draftBucket = creation ? null : draftKey ?? workspaceId;
  const inputPendingQuestion = !!pendingQuestion;
  const backgroundBusy = surfaceKind === 'dispatch' && busy && !!schedulerBackground;
  const [menu, setMenu] = useState<MenuKind>(null);
  const [query, setQuery] = useState('');
  const [triggerStart, setTriggerStart] = useState(0);
  const [activeIdx, setActiveIdx] = useState(0);
  const { value: fallbackText, request: requestFallback, settle: settleFallback } =
    usePendingDecision<string, 'sent' | 'failed' | 'cancelled'>(draftBucket, 'cancelled');
  const editableRef = useRef<ComposerEditableHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // 输入框上方 hint 条已移除（2026-10-20 用户定稿）：失败/被拒提示改走桌面通知
  const imgs = useComposerImages(t, draftBucket, notifyComposerError, draftBucket !== null, undefined, creation?.attachments);
  const [draftEmpty, setDraftEmpty] = useState(true);
  const skillScope = JSON.stringify([creation?.rootId, skillTarget, creation?.skillFileReference]);
  const draft = useComposerDraft({ draftBucket, initialText: creation?.initialText, editableRef,
    skillContext: creation ? { scope: skillScope, extensionSkillNames } : undefined, onValueChange: text => {
    setDraftEmpty(text.length === 0);
    onValueChange?.(text);
    modelMention.onDraftChange(text);
  } });
  const modelMention = useComposerModelMention({ scope: workerRoutingScope, bucket: draftBucket, editableRef, active: interactionActive && !disabled });
  const validateObjects = (text: string): boolean => {
    if (creation && composerObjectReferences(text).length > 0) {
      notifyComposerError(t('新建任务尚无可校验的接收会话，请重新选择文件引用或在会话创建后引用对象'));
      return false;
    }
    if (composerObjectReferences(text).some(item => (item.reference.kind !== 'file' && !objectsAvailable) || !validateComposerObjectReference(item.reference, workspaceId, sessions, workspaces))) {
      notifyComposerError(t('引用已失效或接收者无法读取，请移除或重新选择'));
      return false;
    }
    return true;
  };
  const validateSend = (send: Props['onSend']): Props['onSend'] => (text, images) =>
    !validateObjects(text) ? Promise.resolve(false) : hasWorkerModelMentions(text) ? modelMention.validate(text).then(valid => valid && send(text, images)) : send(text, images);
  const sendDraft = validateSend(onSend);
  const sendQueued = validateSend(onSendResolved ?? onSend);
  const sendNow = onSendNowResolved ?? onSendNow;
  const steerOnEnter = !!onSendNow && !creation && busy && !backgroundBusy && !inputPendingQuestion && imgs.images.length === 0;
  const sendDraftNow = async (text: string): Promise<boolean> => {
    if (!onSendNow) return false;
    if (!validateObjects(text)) return false;
    const resolvedText = resolveSendNowText?.(text) ?? text;
    if (hasWorkerModelMentions(text) && !await modelMention.validate(text)) return false;
    const result = await onSendNow(resolvedText).catch(() => 'failed');
    if (result === 'unsupported' && onSendNowFallback) {
      const fallback = await requestFallback(resolvedText);
      if (fallback === 'failed') notifyComposerError(t('立即发送失败，请重试'));
      return fallback === 'sent';
    }
    if (result === 'failed') notifyComposerError(t('立即发送失败，请重试'));
    if (result === 'unsupported') notifyComposerError(t('当前引擎不支持立即插话，请稍后重试'));
    if (result === 'queued') notifyComposerError(t('当前回合不接受插话，已加入排队末尾'));
    return result === 'sent' || result === 'steered' || result === 'queued';
  };
  const completeFallback = async (method: 'mail' | 'interrupt') => {
    if (fallbackText === null || !onSendNowFallback) return;
    try {
      const text = method === 'mail' ? serializeWorkerModelMentions(fallbackText, 'worker') : fallbackText;
      const ok = validateObjects(fallbackText) && await modelMention.validate(fallbackText) && await onSendNowFallback(text, method);
      settleFallback(ok ? 'sent' : 'failed');
    } catch {
      settleFallback('failed');
    }
  };
  const fillDraft = (
    text: string,
    images?: Array<{ id: string; data: string; mimeType: string; name?: string; size?: number; url?: string }>
  ): void => {
    const current = draft.valueRef.current;
    draft.applyValue(current && text ? `${current}\n${text}` : current || text || '');
    const nextImgs = (images ?? []).map((im) => ({
      ...im,
      id: im.id || `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      data: im.data,
      mimeType: im.mimeType,
      ...(im.name ? { name: im.name } : {}),
      ...(typeof im.size === 'number' ? { size: im.size } : {}),
      url: im.url || `data:${im.mimeType};base64,${im.data}`
    }));
    imgs.setImages(previous => [...previous, ...nextImgs.filter(image => !previous.some(old => old.id === image.id))]);
  };
  const queue = useTosendQueue({
    draftBucket, enabled: !creation,
    editableRef,
    onSendNow: sendNow ? text => !validateObjects(text) ? Promise.resolve('failed' as const) : hasWorkerModelMentions(text)
      ? modelMention.validate(text).then(valid => valid ? sendNow(text) : 'failed')
      : sendNow(text) : undefined,
    onSendNowFallback: onSendNowFallback ? async text => await requestFallback(text) === 'sent' ? 'sent' : 'failed' : undefined,
    onCancelQueued,
    onEditQueued,
    onReorderQueued,
    onSend: sendQueued,
    getQueuedImages,
    prepareManualDraft,
    restoreManualDraft,
    onFillDraft: fillDraft
  });
  const qip = useQuickInputPhrases({
    value: draft.value,
    applyValue: draft.applyValue,
    setMenu,
    editableRef
  });
  // Pi custom mode is a launch-time choice for GUI Worker sessions. The session
  // still keeps the persisted preset in its surface snapshot, but the live
  // composer must not offer a control that cannot be changed after launch.
  const composerPreset = surfaceKind === 'gui-session' ? undefined : preset;
  const separatePreset = surfaceKind === 'gui-session' && !!composerPreset;
  const menus = useComposerMenus(composerPreset, separatePreset);
  const [modelMenuScope, setModelMenuScope] = useState({ active: interactionActive, bucket: draftBucket });
  if (modelMenuScope.active !== interactionActive || modelMenuScope.bucket !== draftBucket) {
    if (!interactionActive || modelMenuScope.bucket !== draftBucket) menus.setShowModelMenu(false);
    setModelMenuScope({ active: interactionActive, bucket: draftBucket });
  }
  const slash = useComposerSlashMenu({
    workspaceId,
    menu,
    setMenu,
    query,
    setQuery,
    triggerStart,
    setTriggerStart,
    activeIdx,
    setActiveIdx,
    surfaceKind,
    skillTarget, rootId: creation?.rootId, cliInput: !!creation, extensionSkills: creation ? extensionSkillNames : undefined,
    engineSlashCommands,
    onCompact,
    requestRecordingAvailable: !!onRecordRequests,
    editableRef,
    onOpenHarness: modelMention.available ? modelMention.open : undefined,
    harnessTerms: [harnessId, chatStatus?.modelId, chatStatus?.modelLabel, chatStatus?.providerId],
    objectReferences: objectsAvailable,
    sessionItems: sessionActions.items
  });
  const cmds = useComposerCommands({
    menu,
    setMenu,
    slashItems: slash.slashItems,
    mentionItems: slash.mentionItems,
    activeIdx,
    replaceTrigger: slash.replaceTrigger,
    completePath: slash.completePath,
    activateMentionAction: item => {
      if (item.id === 'include-archived') { slash.toggleArchived(); return true; }
      if (item.disabledReason) { notifyComposerError(t(item.disabledReason)); return true; }
      if (!item.object?.reference) return false;
      const reference = item.object.reference;
      if (!validateObjects(encodeComposerObjectReference(reference))) return true;
      slash.replaceTrigger({ type: 'object', label: '@' + reference.title, serializedText: encodeComposerObjectReference(reference) });
      return true;
    },
    executeSessionAction: sessionActions.execute,
    durableFiles: !creation && !isWebGateway(),
    skillSelection: creation?.skillFileReference ? item => item.skillFilePath ? {
      type: 'skill', name: item.id.slice(6), title: item.skillFilePath,
      serializedText: composerSkillReference(item.id.slice(6), item.skillFilePath)
    } : null : undefined,
    fileSelection: creation?.cli ? file => file.absolutePath ? { type: 'file', path: file.absolutePath,
      label: '@' + (file.displayPath ?? file.path) + (file.isDirectory ? '/' : ''),
      serializedText: composerFileReference(file.isDirectory ? file.absolutePath.replace(/[\\/]?$/, '/') : file.absolutePath) } : null : undefined,
    openHarness: () => slash.openHarness('trigger'),
    applyValue: draft.applyValue,
    enterCmdMode: qip.enterCmdMode,
    toggleModelMenu: menus.toggleModelMenu,
    onClear,
    onCompact,
    onRecordRequests,
    onLocalCommand,
    onStop
  });
  const send = useComposerSubmit({
    cmdMode: qip.cmdMode,
    qipFiltered: qip.qipFiltered,
    qipActive: qip.qipActive,
    setQipActive: qip.setQipActive,
    insertPhrase: qip.insertPhrase,
    exitCmdMode: qip.exitCmdMode,
    valueRef: draft.valueRef,
    busy,
    disabled,
    clearing: cmds.clearing || imgs.loading, creation, nativeSlashCommands: !!creation,
    images: imgs.images,
    setImages: imgs.setImages,
    menu,
    setMenu,
    itemCount: slash.itemCount,
    activeIdx,
    setActiveIdx: slash.highlight,
    applyValue: draft.applyValue,
    applyItem: cmds.applyItem,
    cycleMentionFilter: slash.cycleMentionFilter,
    canCompletePath: slash.canCompletePath,
    openHarness: () => slash.openHarness('draft'),
    executeSessionCommand: sessionActions.executeText,
    engineSlashCommands,
    runClear: cmds.runClear,
    runCompact: cmds.runCompact,
    toggleModelMenu: menus.toggleModelMenu,
    enterCmdMode: qip.enterCmdMode,
    onCompact,
    onRecordRequests,
    onSend: sendDraft,
    onSendNow: steerOnEnter ? sendDraftNow : undefined,
    onStop,
    onLocalCommand,
    tosend: queue.tosend,
    addTosend: queue.addTosend,
    extensionTask,
    workflowCommands: surfaceKind === 'dispatch',
    pendingQuestion: inputPendingQuestion
  });
  const inserts = useComposerInsertions({
    allowImages,
    disabled,
    requireTarget: !!creation, formatPathReferences: creation?.cli ? paths => paths.map(composerFileReference).join(' ') + ' ' : undefined,
    pendingInsert,
    onPendingInsertConsumed,
    draftBucket,
    valueRef: draft.valueRef,
    applyValue: draft.applyValue,
    setValue: draft.setValue,
    setHasText: draft.setHasText,
    onValueChangeRef: draft.onValueChangeRef,
    cmdMode: qip.cmdMode,
    refreshMenuFromCaret: slash.refreshMenuFromCaret,
    editableRef,
    addImageFiles: imgs.addImageFiles,
    setImages: imgs.setImages,
    insertAtCaret: slash.insertAtCaret,
    setShowPlusMenu: menus.setShowPlusMenu
  });

  const inputLocked = !!disabled || cmds.clearing;
  const [replySelection, setReplySelection] = useState<{ messageId: string; index: number } | null>(null);
  const replyState = useReplySuggestions(draftBucket ?? '', replySuggestions, onClearReplySuggestions, notifyComposerError);
  const visibleReplies = draftEmpty && imgs.images.length === 0 && !imgs.loading && !cmds.clearing && !qip.cmdMode ? replyState.visible : null;
  const { presence: replyPresence, value: replySnapshot } = usePresenceValue(visibleReplies);
  const replyIndex = replySnapshot && replySelection?.messageId === replySnapshot.messageId
    ? Math.min(replySelection.index, replySnapshot.replies.length - 1) : 0;
  const ghostReply = visibleReplies?.replies[replyIndex];

  // 状态条数据面（ChatSurfaceView 装配；缺数据时无模型按钮）
  const statusModel = (chatStatus?.modelLabel ?? '').trim();
  const compactToolbar = !creation;
  const thinkingLevel = chatStatus?.thinkingLevel;
  const modeLabel = (m: GuiWorkerMode): string =>
    modeChipLabels?.[m] ? t(modeChipLabels[m]!) : MODE_META[m].label;
  const usage = chatStatus ? deriveContextUsage(chatStatus.usage, statusModel, t) ??
    (thinkingLevel !== undefined ? { frac: null, label: '' } : null) : null;
  const statusTitle = chatStatus ? chatStatus.title ?? usage?.label : undefined;
  const staleUsageAt = chatStatus?.usage?.stale ? chatStatus.usage.ts : undefined;
  const presetName = composerPreset
    ? (menus.presetRoster?.find((p) => p.id === composerPreset.id)?.name ?? composerPreset.id)
    : '';

  const anchorName = '--task-editor-' + React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const flyoutAnchor = creation ? { ref: qip.composerRef, name: anchorName } : undefined;
  const trigger = usePresenceValue(creation && interactionActive ? menu : null, MOTION.menuMs);
  const menuKind = creation ? trigger.value : menu;
  useDismissOnOutsideClick(!!creation && !!menu, [qip.composerRef, slash.menuRef], () => setMenu(null));
  const suggestions = <>
      {menuKind && (
        <ComposerTriggerMenu
          menu={menuKind} presence={creation ? trigger.presence : undefined}
          slashItems={slash.slashItems}
          mentionItems={slash.mentionItems}
          pathQuery={slash.pathQuery}
          fileLoading={slash.fileLoading}
          fileStatus={slash.fileStatus}
          activeIdx={activeIdx}
          menuRef={slash.menuRef}
          listId={slash.listId}
          workspaceId={workspaceId}
          onHover={slash.highlight}
          onApply={(i) => void cmds.applyItem(i)}
          onComplete={slash.completePath}
          canCompletePath={slash.canCompletePath}
          onPathBack={slash.pathBack}
          mentionFilter={slash.mentionFilter}
          onMentionFilter={slash.selectMentionFilter}
        />
      )}
      <ComposerQuickInputPanel
        presence={qip.qipPresence}
        qipRef={qip.qipRef}
        qipEdit={qip.qipEdit}
        setQipEdit={qip.setQipEdit}
        qipFiltered={qip.qipFiltered}
        phrasesCount={qip.phrases.length}
        qipActive={qip.qipActive}
        setActive={qip.setQipActive}
        qipKeyRef={qip.qipKeyRef}
        qipValueRef={qip.qipValueRef}
        onKeyDown={qip.onQipKeyDown}
        onInsert={qip.insertPhrase}
        onSave={qip.savePhrase}
        onClose={creation ? () => qip.exitCmdMode() : undefined}
        onDelete={(id) => qip.setPhrases((prev) => removeQuickPhrase(prev, id))}
      />
  </>;

  return (
    <>
    <div className="agent-composer" ref={qip.composerRef}
      data-reserve-reply-suggestions={reserveReplySuggestions && !creation ? 'true' : undefined}
      style={flyoutAnchor ? { anchorName } as React.CSSProperties : undefined} onDragOver={inserts.onDragOver} onDrop={inserts.onDrop}>
      {flyoutAnchor ? interactionActive && !modelMention.request && (trigger.presence.mounted || qip.qipPresence.mounted) &&
        <ComposerFlyout anchor={flyoutAnchor}>{suggestions}</ComposerFlyout> : suggestions}
      {sessionActions.node}
      <div className="chat-input-row">
        <div className="chat-input-shell">
          {!creation && <QueueSendPanel
            renderHeader={capsule => <div className="composer-actions-header">
              {(replyPresence.mounted || visibleReplies) && replySnapshot ? (
                <div className={`acc${visibleReplies || replyPresence.stage === 'in' ? ' is-open' : ''}`}
                  style={visibleReplies ? { transition: 'none' } : undefined}
                  aria-hidden={replyPresence.stage === 'out' || !!disabled} {...(replyPresence.stage === 'out' || disabled ? { inert: '' } : {})}>
                  <div className="acc-body"><ComposerReplySuggestions suggestions={replySnapshot} selectedIndex={replyIndex}
                    clearing={replyState.clearing} onSelect={index => {
                      setReplySelection({ messageId: replySnapshot.messageId, index }); editableRef.current?.focus();
                    }} onClear={onClearReplySuggestions ? () => { editableRef.current?.focus(); void replyState.clear(replySnapshot); } : undefined}/></div>
                </div>
              ) : null}
              {capsule}
              <ComposerCommandChip cmdMode={qip.cmdMode} onExitCmdMode={() => qip.exitCmdMode()}/>
              {requestRecordingShortcut}
            </div>}
            autoItems={queuedItems ?? NO_QUEUED_ITEMS}
            busy={busy}
            manualItems={queue.tosend.map((i) => ({
              id: i.id,
              text: i.text,
              ...(i.images?.length
                ? {
                    imageCount: i.images.length,
                    imagePreviews: i.images.map((im) => ({
                      id: im.id,
                      url: `data:${im.mimeType};base64,${im.data}`,
                      ...(im.name ? { name: im.name } : {})
                    }))
                  }
                : {})
            }))}
            onSendNow={(item, lane) => void queue.handlePanelSendNow(item, lane)}
            onEditToDraft={queue.handlePanelEditToDraft}
            onDelete={queue.handlePanelDelete}
            onReorder={queue.handlePanelReorder}
            onMoveLane={queue.handlePanelMoveLane}
          />}

          <ComposerAttachBar
            key={draftBucket}
            allowImages={allowImages}
            images={imgs.images}
            onRemoveImage={imgs.removeImage}
            fileInputRef={fileInputRef}
            onPickFiles={imgs.addImageFiles}
          />
          <div className="composer-ta-wrap">
            <ComposerEditable
              suggestionListId={menu ? slash.listId : undefined}
              activeSuggestionId={menu && slash.itemCount > 0 ? slash.listId + '-' + activeIdx : undefined}
              ref={editableRef} ariaLabel={creation?.label} enterNewline={!!creation}
              value={draft.value}
              extensionSkillNames={extensionSkillNames}
              noteTokens={noteTokens}
              disabled={inputLocked}
              placeholder={
                placeholder ?? (qip.cmdMode === 'quickInput'
                  ? t('输入即搜索，↑↓ 选择，Enter 插入')
                  : creation ? creation.placeholder
                  : inputPendingQuestion && !imgs.images.length
                    ? t('输入选项作答，或发送新消息')
                  : busy
                    ? steerOnEnter
                      ? t('Agent 正在工作，Enter 插话…')
                      : queue.tosend.length > 0
                        ? t('Agent 正在工作，Enter 加入手动确认发送…')
                        : backgroundBusy
                          ? t('后台处理中，发送后将排队…')
                          : t('Agent 正在工作，输入内容发送后将排队…')
                    : allowImages
                      ? t('对 Agent 说点什么（可粘贴/选择文件，/ 快捷指令，Enter 发送）')
                      : t('对 Agent 说点什么（/ 快捷指令，Enter 发送）'))
              }
              onChange={inserts.onEditorChange}
              onCaretMove={inserts.onEditorCaretMove}
              onKeyDown={event => {
                send.onKeyDown(event);
                if (event.defaultPrevented || event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey ||
                    event.nativeEvent.isComposing || draft.valueRef.current !== '' || inputLocked || !visibleReplies) return;
                if (event.shiftKey) {
                  if (visibleReplies.replies.length < 2) return;
                  event.preventDefault();
                  if (!event.repeat) {
                    setReplySelection(previous => {
                      const index = previous?.messageId === visibleReplies.messageId
                        ? Math.min(previous.index, visibleReplies.replies.length - 1) : 0;
                      return { messageId: visibleReplies.messageId, index: (index + 1) % visibleReplies.replies.length };
                    });
                  }
                  return;
                }
                if (event.repeat || !ghostReply) return;
                event.preventDefault();
                editableRef.current?.insertText(ghostReply);
              }}
              onFocus={() => {
                if (draftBucket) setLastFocusedDraftBucket(draftBucket);
              }}
              onPasteFiles={allowImages ? imgs.addImageFiles : undefined}
              onPasteNativeFiles={allowImages ? imgs.pasteNativeFiles : undefined}
              onNoteTokenClick={onNoteTokenClick}
              onNoteTokenDelete={onNoteTokenDelete}
              onModelTokenClick={modelMention.open}
              onObjectTokenClick={reference => { void navigateComposerObjectReference(reference, workspaceId, sessions, {
                workspaces, openFile: requestOpenWorkspaceFile, showWorkspace: requestShowWorkspace
              }).catch(error => notifyComposerError(String(error))); }}
            />
            {ghostReply ? <div className="composer-ghost-suggestion" aria-hidden="true">{ghostReply}</div> : null}
          </div>
          {modelMention.error ? <ErrorTip message={modelMention.error} /> : null}
          <div className={`agent-composer-toolbar${compactToolbar ? ' is-compact' : ''}`}>
            <div className="agent-composer-tb-left">
              <ComposerToolbarLeft
                flyoutAnchor={flyoutAnchor} plusMenu={plusMenu}
                compactMode={compactToolbar}
                allowImages={allowImages}
                showPlusMenu={menus.showPlusMenu}
                setShowPlusMenu={menus.setShowPlusMenu}
                plusMenuPresence={menus.plusMenuPresence}
                plusMenuRef={menus.plusMenuRef}
                plusPopupRef={menus.plusPopupRef}
                insertTriggerChar={inserts.insertTriggerChar}
                fileInputRef={fileInputRef}
                onModeChange={onModeChange}
                permissionConfiguration={permissionConfiguration}
                mode={mode}
                modeLabel={modeLabel}
                modeOrder={modeOrder}
                modeDescriptions={modeDescriptions}
                modeDisabled={modeDisabled}
                modeSwitchLocked={modeSwitchLocked}
                modeSwitchLockedTitle={modeSwitchLockedTitle}
                disabled={disabled}
                preset={composerPreset}
                separatePreset={separatePreset}
                presetRoster={menus.presetRoster}
                presetError={menus.presetError}
                presetName={presetName}
                showModeMenu={menus.showModeMenu}
                setShowModeMenu={menus.setShowModeMenu}
                modeMenuPresence={menus.modeMenuPresence}
                modeMenuRef={menus.modeMenuRef}
                modePopupRef={menus.modePopupRef}
                showPresetMenu={menus.showPresetMenu}
                setShowPresetMenu={menus.setShowPresetMenu}
                presetMenuPresence={menus.presetMenuPresence}
                presetMenuRef={menus.presetMenuRef}
              />
              {nativeSettings}
              {reminders}
              {bgTasks ? (
                <BgTasksArea sessionId={bgTasks.sessionId} cwd={bgTasks.cwd} workspaceId={bgTasks.workspaceId} iconOnly={compactToolbar} />
              ) : null}
            </div>
            <div className="agent-composer-tb-right">
              {usage ? (
                <ComposerContextUsage usage={usage} staleAt={staleUsageAt} thinkingLevel={thinkingLevel} />
              ) : null}
              {statusModel || chatStatus?.modelParameters?.length || chatStatus?.modelPickerTarget || harnessId ? (
                <ComposerModelCluster
                  interactionActive={interactionActive}
                  statusModel={statusModel || (harnessId ? t('跟随引擎默认') : t('模型参数'))}
                  harnessId={harnessId}
                  statusTitle={statusTitle}
                  chatStatus={chatStatus}
                  showModelMenu={menus.showModelMenu}
                  setShowModelMenu={menus.setShowModelMenu}
                  toggleModelMenu={menus.toggleModelMenu}
                  modelMenuPresence={menus.modelMenuPresence}
                  modelMenuRef={menus.modelMenuRef}
                  modelPopupRef={menus.modelPopupRef}
                />
              ) : null}
              {creation?.targetButton}
              {creation ? <button type="button" className="git-btn primary task-composer-submit"
                disabled={inputLocked || creation.submitDisabled || !!qip.cmdMode || imgs.loading || send.submitting || (!draft.hasText && !imgs.images.length && !creation.allowEmpty)}
                onClick={() => void send.submit()}>{creation.submitLabel}</button> : <div className="composer-send-actions" role="group" aria-label={t('发送操作')}>
                <ComposerDraftCapsules
                  hasText={draft.hasText}
                  hasImages={imgs.images.length > 0}
                  busy={busy}
                  queuedCount={queuedItems?.length ?? 0}
                  manualCount={queue.tosend.length}
                  disabled={inputLocked || !!qip.cmdMode || imgs.loading || send.submitting}
                  onToManual={() => {
                    const text = draft.valueRef.current.trim();
                    const pendingImgs = imgs.images.length > 0 ? [...imgs.images] : undefined;
                    if (qip.cmdMode || (!text && !pendingImgs)) return;
                    queue.addTosend(text, pendingImgs);
                    if (pendingImgs) imgs.setImages([]);
                    draft.applyValue('');
                    setMenu(null);
                  }}
                  onToQueue={() => {
                    const text = draft.valueRef.current.trim();
                    if (qip.cmdMode || (!text && imgs.images.length === 0)) return;
                    const pendingImgs = imgs.images.length > 0 ? [...imgs.images] : undefined;
                    void Promise.resolve(sendDraft(text, pendingImgs)).then((ok) => {
                      if (ok === false) return;
                      if (pendingImgs) {
                        const sentIds = new Set(pendingImgs.map((im) => im.id));
                        imgs.setImages((prev) => prev.filter((im) => !sentIds.has(im.id)));
                      }
                      if (draft.valueRef.current.trim() === text) draft.applyValue('');
                      setMenu(null);
                    });
                  }}
                />
                <ComposerSendButtons
                  submitting={send.submitting}
                  busy={busy}
                  backgroundBusy={backgroundBusy}
                  steerOnEnter={steerOnEnter}
                  onStop={onStop}
                  inputLocked={inputLocked || !!qip.cmdMode || imgs.loading}
                  hasText={draft.hasText && !qip.cmdMode}
                  manualCount={queue.tosend.length}
                  pendingQuestion={inputPendingQuestion}
                  imagesCount={imgs.images.length}
                  onSubmit={() => void send.submit()}
                />
              </div>}
            </div>
          </div>
        </div>
      </div>
      </div>
      <SteerFallbackDialog
        text={fallbackText === null ? null : summarizeComposerObjectReferences(summarizeWorkerModelMentions(fallbackText))}
        onCancel={() => settleFallback('cancelled')}
        onMail={() => void completeFallback('mail')}
        onInterrupt={() => void completeFallback('interrupt')}
      />
      <WorkerTargetDialog mention request={modelMention.request} onClose={modelMention.close} onSelect={modelMention.apply} />
    </>
  );
}

export const AgentComposer = React.memo(AgentComposerInner);
