import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Clipboard, FlatList, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import type { MobileApproval, MobileConversation, MobileMessage, MobileQuestion, MobileQuestionAnswer, MobileQuestionItem, MobileQuestionReply } from '@muster/mobile-protocol';
import type { MobileDevice, MobileModel, MobileOpenThread, MobileThreadRef } from '../model';
import { NativeMarkdown, markdownSelectionText } from './NativeMarkdown';
import { ThreadComposer, type ThreadOverlayBack } from './ThreadComposer';
import { Button, DetailHeader, EmptyState, Glyph, IconButton, Notice, Pill, connectionPresentation, errorText } from './Primitives';
import { LinkedImage, MessageImage, ThreadImageViewer, WorkspaceIdentity, type ImagePreview } from './RemoteImages';
import { formatConversationTime } from './Home';
import { MotionPanel, useMobilePresence, useMobileReducedMotion } from './motion';
import { inputColors, layout, type MobileColors } from './theme';

const QUESTION_INPUT_LIMIT = 4_096;
const LATEST_THRESHOLD = 58;
const END_ALIGNMENT_TOLERANCE = 1;
const MAX_END_ALIGNMENT_RETRIES = 2;

type ApprovalResult = 'approved' | 'denied';
type QuestionResult = 'answered' | 'aborted';
type PendingOperation = { kind: 'approval' | 'answer'; id: string };
type ThreadOverlay = { kind: 'menu' | 'selection'; text: string } | { kind: 'image'; image: ImagePreview };

function conversationTranscript(raw: readonly MobileMessage[]): MobileMessage[] {
  return raw.flatMap(message => {
    let parts = message.parts;
    if (!parts?.length) {
      parts = [];
      if (message.text) parts.push({ kind: 'text', text: message.text });
      if (message.approval) parts.push({ kind: 'approval', approval: message.approval });
      if (message.question) parts.push({ kind: 'question', question: message.question });
    }
    const visible = parts.filter(part => {
      if (part.kind === 'text') return message.role !== 'system' && !!part.text.trim();
      return part.kind === 'approval' || part.kind === 'question' || part.kind === 'notice';
    });
    // A thinking-only turn can carry a host-generated informational notice.
    // Keep failure details and prompts that need action on the phone.
    if (parts.some(part => part.kind === 'thinking') && visible.every(part => part.kind === 'notice' && part.tone === 'info')) {
      visible.length = 0;
    }
    const standaloneMedia = message.attachments?.length || message.images?.some(image => !image.source);
    return visible.length || standaloneMedia ? [{ ...message, parts: visible }] : [];
  });
}

function ApprovalCard({ approval, result, hostName, colors, disabled, busy, respond }: {
  approval: MobileApproval; result?: ApprovalResult; hostName: string; colors: MobileColors; disabled: boolean; busy: boolean; respond: (approved: boolean) => void;
}) {
  const state = approval.state && approval.state !== 'pending' ? approval.state : result;
  const waiting = !state;
  return (
    <View style={[styles.requestCard, { borderColor: colors.line, backgroundColor: waiting ? colors.tint : colors.raised }]}>
      <View style={styles.requestHeading}>
        <Glyph name="shield-checkmark-outline" size={19} color={waiting ? colors.text : colors.secondary} />
        <Text style={[styles.requestLabel, { color: waiting ? colors.text : colors.secondary }]}>{waiting ? '需要审批' : state === 'approved' ? '已允许' : state === 'denied' ? '已拒绝' : '已处理'}</Text>
      </View>
      <Text style={[styles.requestTitle, { color: colors.text }]}>{approval.title}</Text>
      <Text style={[styles.requestContext, { color: colors.secondary }]}>执行设备 · {hostName}</Text>
      {approval.detail ? <Text style={[styles.code, { color: colors.text, backgroundColor: colors.page }]}>{approval.detail}</Text> : null}
      {waiting && (approval.canDeny !== false || approval.canApprove !== false) ? (
        <View style={styles.requestActions}>
          {approval.canDeny !== false ? <Button colors={colors} label="拒绝" kind="secondary" style={layout.fill} disabled={disabled || busy}
            testID={`approval-deny-${approval.id}`} onPress={() => respond(false)} /> : null}
          {approval.canApprove !== false ? <Button colors={colors} label="允许" style={layout.fill} disabled={disabled || busy}
            testID={`approval-allow-${approval.id}`} onPress={() => respond(true)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function emptyAnswer(item: MobileQuestionItem): MobileQuestionAnswer {
  return { id: item.id, selected: [], ...(item.textInput ? { custom: item.textInput.defaultValue ?? '' } : {}) };
}

function QuestionCard({ question, result, hostName, colors, disabled, busy, respond }: {
  question: MobileQuestion; result?: QuestionResult; hostName: string; colors: MobileColors; disabled: boolean; busy: boolean;
  respond: (answer: MobileQuestionReply) => void;
}) {
  const structured = !!question.items?.length;
  const items: MobileQuestionItem[] = question.items?.length ? question.items : [{ id: question.id, text: question.text, options: question.options }];
  const [drafts, setDrafts] = useState<ReadonlyMap<string, MobileQuestionAnswer>>(new Map());
  const draftsForCurrentItems = items.map((item) => drafts.get(item.id) ?? emptyAnswer(item));
  const answers = items.map((item, index): MobileQuestionAnswer => {
    const draft = draftsForCurrentItems[index];
    if (item.textInput) return { id: item.id, selected: [], custom: draft.custom ?? '' };
    const custom = draft.custom?.trim();
    return { id: item.id, selected: custom && !item.multiSelect ? [] : draft.selected, ...(custom ? { custom } : {}) };
  });
  const aborted = question.status === 'aborted' || (question.status !== 'answered' && result === 'aborted');
  const closed = aborted || result === 'answered' || question.answered || question.status === 'answered';
  const canRespond = items.every((item, index) => !!item.textInput?.allowEmpty || !!answers[index].selected.length || !!answers[index].custom?.trim());
  const review = items.length === 1 && items[0].intent?.kind === 'plan-review' && answers[0].selected.includes(items[0].intent.approve ?? '');

  return (
    <View style={[styles.requestCard, { borderColor: colors.line, backgroundColor: closed ? colors.raised : colors.tint }]}>
      <View style={styles.requestHeading}>
        <Glyph name="chatbubble-ellipses-outline" size={19} color={closed ? colors.secondary : colors.text} />
        <Text style={[styles.requestLabel, { color: closed ? colors.secondary : colors.text }]}>{aborted
          ? (question.abortReason === 'superseded' ? '提问已被新消息取代' : '提问已取消') : closed ? '已回答' : 'Agent 有一个问题'}</Text>
      </View>
      <Text style={[styles.requestContext, { color: colors.secondary }]}>来自 {hostName}</Text>
      {question.items?.length && question.text && question.text !== items[0]?.text ? <NativeMarkdown text={question.text} colors={colors} /> : null}
      {items.map((item, index) => {
        const next = draftsForCurrentItems[index];
        const editable = !closed && !disabled && !busy;
        const recorded = question.answers?.find(answer => answer.id === item.id) ?? (result === 'answered' && !aborted ? answers[index] : undefined);
        const pickedLabels = recorded?.selected.map(value => item.options?.find(option => option.value === value)?.label ?? value) ?? [];
        const recordedText = recorded?.custom === '' ? '空文本' : recorded?.custom && !recorded.custom.trim() ? '空白文本' : recorded?.custom;
        return (
          <View key={item.id} style={styles.questionItem}>
            {item.header ? <Text style={[styles.requestLabel, { color: colors.secondary }]}>{item.header}</Text> : null}
            <NativeMarkdown text={item.text} colors={colors} />
            {item.detail ? <NativeMarkdown text={item.detail} colors={colors} foreground={colors.secondary} /> : null}
            {closed && (pickedLabels.length || recordedText) ? <View style={[styles.recorded, { backgroundColor: colors.page }]}>
              {pickedLabels.map((label, position) => <Text key={`${position}-${label}`} style={[styles.optionLabel, { color: colors.accent }]}>{label}</Text>)}
              {recordedText ? <NativeMarkdown text={recordedText} colors={colors} /> : null}
            </View> : null}
            {!closed ? item.options?.map((option) => {
              const selected = next.selected.includes(option.value);
              return (
                <Pressable accessibilityRole={item.multiSelect ? 'checkbox' : 'radio'} accessibilityState={{ checked: selected, disabled: !editable }}
                  key={option.value} testID={`question-option-${question.id}-${item.id}-${option.value}`} disabled={!editable}
                  style={({ pressed }) => [styles.option, { borderColor: selected ? colors.accent : colors.line, backgroundColor: pressed ? colors.pressed : selected ? colors.tint : colors.page }]}
                  onPress={() => setDrafts((current) => {
                    const draft = current.get(item.id) ?? emptyAnswer(item);
                    const picks = draft.selected.includes(option.value) ? draft.selected.filter((value) => value !== option.value)
                      : item.multiSelect ? [...draft.selected, option.value] : [option.value];
                    return new Map(current).set(item.id, { ...draft, selected: picks, custom: item.multiSelect ? draft.custom : undefined });
                  })}>
                  <Glyph name={selected ? 'checkmark-circle-outline' : 'ellipse-outline'} size={18} color={selected ? colors.accent : colors.muted} />
                  <View style={styles.optionCopy}>
                    <Text style={[styles.optionLabel, { color: colors.text }]}>{option.label}</Text>
                    {option.description ? <NativeMarkdown text={option.description} colors={colors} foreground={colors.secondary} /> : null}
                  </View>
                </Pressable>
              );
            }) : null}
            {!closed ? (
              <TextInput testID={`question-input-${question.id}-${item.id}`} accessibilityLabel={`回答${item.text}`} editable={editable}
                {...inputColors(colors)}
                value={next.custom ?? ''} onChangeText={(custom) => setDrafts((current) => {
                  const draft = current.get(item.id) ?? emptyAnswer(item);
                  return new Map(current).set(item.id, { ...draft, selected: !item.multiSelect && custom.trim() ? [] : draft.selected, custom });
                })}
                placeholder={item.textInput?.placeholder || (item.options?.length ? '输入自己的回答' : '输入回答')} placeholderTextColor={colors.muted}
                multiline={item.textInput ? (item.textInput.multiline ?? true) : false} maxLength={QUESTION_INPUT_LIMIT}
                style={[styles.answerInput, { color: colors.text, borderColor: colors.line, backgroundColor: colors.page }]} />
            ) : null}
          </View>
        );
      })}
      {!closed ? <View style={styles.requestActions}>
        {question.canAbort ? <Button colors={colors} label="取消提问" kind="secondary" style={layout.fill} testID={`question-abort-${question.id}`}
          disabled={disabled || busy} onPress={() => respond({ abort: true })} /> : null}
        <Button colors={colors} label={busy ? '正在提交…' : review ? '批准计划' : '提交回答'} icon="checkmark-outline" style={layout.fill}
          testID={`question-submit-${question.id}`} disabled={!canRespond || disabled} busy={busy}
          onPress={() => respond(structured ? answers : answers[0].selected[0] || answers[0].custom || '')} />
      </View> : null}
    </View>
  );
}

function MessageRow({ message, previous, detail, hostName, colors, online, mediaVersion, pending, approvalResults, questionResults, approve, answer, reference, model,
  openImage, openMessageMenu }: {
  message: MobileMessage; previous?: MobileMessage; detail?: MobileConversation; hostName: string; colors: MobileColors; online: boolean; pending?: PendingOperation;
  mediaVersion?: number;
  approvalResults: ReadonlyMap<string, ApprovalResult>; questionResults: ReadonlyMap<string, QuestionResult>; approve: (id: string, approved: boolean) => void;
  answer: (id: string, value: MobileQuestionReply) => void; reference: MobileThreadRef; model: MobileModel;
  openImage: (image: ImagePreview) => void; openMessageMenu: (text: string) => void;
}) {
  const user = message.role === 'user';
  const system = message.role === 'system';
  const disabled = !online || !!pending;
  const showIdentity = !user && !system && previous?.role !== 'assistant';
  const time = formatConversationTime(message.createdAt);
  const showTime = time && (!previous || message.createdAt - previous.createdAt > 1000 * 60 * 10);
  const standaloneImages = message.images?.filter(image => !image.source) ?? [];
  const imageNames = new Set(standaloneImages.map(image => image.name));
  const files = message.attachments?.filter(name => !imageNames.has(name)) ?? [];
  const bubble = [styles.messageBubble, { backgroundColor: user ? colors.tint : system ? colors.raised : colors.page }, user && styles.userBubble, system && styles.systemBubble];
  function displayImage(source: string, alt: string) {
    const image = message.images?.find(item => item.source === source);
    return image ? <MessageImage image={image} reference={reference} messageId={message.id}
      mediaVersion={mediaVersion} online={online} loadImage={model.loadImage} colors={colors} onOpen={openImage} />
      : <LinkedImage source={source} alt={alt} colors={colors} onOpen={openImage} />;
  }
  return (
    <View style={styles.messageRow}>
      {showTime ? <Text style={[styles.timestamp, { color: colors.muted }]}>{time}</Text> : null}
      {showIdentity ? (
        <View style={styles.author}>
          <WorkspaceIdentity title={detail?.workspaceName || 'Agent'} glyph={detail?.icon} kind={detail?.target.kind} colors={colors}
            hostId={reference.hostId} workspaceId={detail?.workspaceId} mediaVersion={mediaVersion} online={online} loadAvatar={model.loadWorkspaceAvatar} />
          <Text numberOfLines={1} style={[styles.authorName, { color: colors.secondary }]}>{detail?.target.kind === 'agent' ? '调度 Agent' : (detail?.title || 'Worker')}</Text>
        </View>
      ) : null}
      {standaloneImages.length || files.length ? (
        <View style={[bubble, styles.mediaBubble]}>
          {standaloneImages.map(image => <MessageImage key={image.id} image={image} reference={reference} messageId={message.id}
            mediaVersion={mediaVersion} online={online} loadImage={model.loadImage} colors={colors} onOpen={openImage} />)}
          {files.map((name, index) => (
            <View key={`${index}-${name}`} style={[styles.messageFile, { backgroundColor: colors.page }]}>
              <Glyph name="attach-outline" size={17} color={colors.accent} />
              <Text numberOfLines={2} style={[styles.messageFileName, { color: colors.text }]}>{name}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {message.parts?.map((part, index) => {
        if (part.kind === 'text') {
          const showActions = () => openMessageMenu(part.text);
          return <Pressable key={index} accessible={false} onLongPress={showActions}
            style={[bubble, (part.text.includes('\n') || /!\[/.test(part.text)) && styles.richBubble]}>
            <NativeMarkdown text={part.text} colors={colors} renderImage={displayImage} onActions={showActions} />
          </Pressable>;
        }
        if (part.kind === 'approval') return <ApprovalCard key={`approval-${part.approval.id}`} approval={part.approval}
          result={approvalResults.get(part.approval.id)} hostName={hostName} colors={colors} disabled={disabled}
          busy={pending?.kind === 'approval' && pending.id === part.approval.id} respond={approved => approve(part.approval.id, approved)} />;
        if (part.kind === 'question') return <QuestionCard key={`question-${part.question.id}`} question={part.question}
          result={questionResults.get(part.question.id)} hostName={hostName} colors={colors} disabled={disabled}
          busy={pending?.kind === 'answer' && pending.id === part.question.id} respond={value => answer(part.question.id, value)} />;
        if (part.kind === 'notice') return <View key={index} style={[styles.transcriptNotice, { borderColor: colors.line, backgroundColor: colors.raised }]}>
          <NativeMarkdown text={part.text} colors={colors} foreground={part.tone === 'error' ? colors.text : colors.secondary} />
        </View>;
        return null;
      })}
    </View>
  );
}

function ThreadOverlays({ overlay, allowed, colors, close, selectText, copyText }: {
  overlay: ThreadOverlay | undefined; allowed: boolean; colors: MobileColors; close: () => void;
  selectText: (text: string) => void; copyText: (text: string) => void;
}) {
  const last = useRef(overlay);
  const open = !!overlay && allowed;
  const content = overlay ?? last.current;
  const { mounted, progress, offset } = useMobilePresence(open, { kind: content?.kind === 'menu' ? 'menu' : 'detail', from: 0, appear: true });
  useLayoutEffect(() => {
    if (overlay && allowed) last.current = overlay;
    else if (!mounted || !allowed) last.current = undefined;
  }, [allowed, mounted, overlay]);
  if (!allowed || !mounted || !content) return null;

  return <Animated.View pointerEvents={open ? 'auto' : 'none'} accessibilityViewIsModal={open}
    importantForAccessibility={open ? 'auto' : 'no-hide-descendants'} accessibilityElementsHidden={!open}
    style={[StyleSheet.absoluteFill, styles.overlay, { opacity: progress, transform: [{ translateY: offset }] }]}>
    {content.kind === 'image' ? <ThreadImageViewer key={content.image.uri} image={content.image} colors={colors} close={close} />
      : content.kind === 'selection' ? <View style={[layout.fill, { backgroundColor: colors.page }]}>
        <View style={styles.selectionHeader}>
          <Text accessibilityRole="header" style={[styles.menuLabel, layout.fill, { color: colors.text }]}>选择文本</Text>
          <IconButton colors={colors} label="关闭文本选择" icon="close" onPress={close} />
        </View>
        <ScrollView bounces={false} overScrollMode="never" contentContainerStyle={styles.selection}>
          <Text style={[styles.selectionHint, { color: colors.secondary }]}>长按文字，然后拖动手柄选择要复制的内容。</Text>
          <Text testID="thread-selectable-text" selectable selectionColor={colors.selection}
            style={[styles.selectionText, { color: colors.text }]}>{content.text}</Text>
        </ScrollView>
      </View> : <>
        <Pressable testID="thread-message-menu-dismiss" accessibilityRole="button" accessibilityLabel="关闭消息菜单" onPress={close}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.text, opacity: 0.14 }]} />
        <View accessibilityRole="menu" style={[styles.messageMenu, layout.hairline, layout.floating, { backgroundColor: colors.page, borderColor: colors.line }]}>
          <Pressable accessibilityRole="menuitem" onPress={() => copyText(content.text)}
            style={({ pressed }) => [styles.menuAction, pressed && { backgroundColor: colors.pressed }]}>
            <Glyph name="copy-outline" size={20} color={colors.text} />
            <Text style={[styles.menuLabel, { color: colors.text }]}>复制</Text>
          </Pressable>
          <Pressable accessibilityRole="menuitem" onPress={() => selectText(content.text)}
            style={({ pressed }) => [styles.menuAction, pressed && { backgroundColor: colors.pressed }]}>
            <Glyph name="text-outline" size={20} color={colors.text} />
            <Text style={[styles.menuLabel, { color: colors.text }]}>选择文本</Text>
          </Pressable>
        </View>
      </>}
  </Animated.View>;
}

export function ThreadScreen({ colors, close, model, thread, device, initialConversation, initialDraft, rememberDraft, dismissOverlay, onInitialViewportReady }: {
  colors: MobileColors; close: () => void; model: MobileModel; thread: MobileOpenThread; device?: MobileDevice; initialConversation?: MobileConversation;
  initialDraft: string; rememberDraft: (value: string) => void; dismissOverlay?: RefObject<ThreadOverlayBack | undefined>;
  onInitialViewportReady?: () => void;
}) {
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pending, setPending] = useState<PendingOperation | undefined>();
  const [error, setError] = useState('');
  const [showLatest, setShowLatest] = useState(false);
  const [overlay, setOverlay] = useState<ThreadOverlay>();
  const dismissComposer = useRef<ThreadOverlayBack | undefined>(undefined);
  const canShowOverlay = !thread.draftDenied && device?.state !== 'revoked';
  const [approvalResults, setApprovalResults] = useState<ReadonlyMap<string, ApprovalResult>>(new Map());
  const [questionResults, setQuestionResults] = useState<ReadonlyMap<string, QuestionResult>>(new Map());
  const attached = useRef(true);
  const initialViewportReady = useRef(false);
  const isLoadingOlder = useRef(false);
  const processing = useRef(false);
  const scrollMode = useRef<'follow' | 'reading' | 'jumping'>('follow');
  const userScroll = useRef(false);
  const dragging = useRef(false);
  const feedSize = useRef({ contentHeight: 0, viewportHeight: 0, offset: 0, bottomInset: 0 });
  const alignment = useRef<{ frame?: number; retries: number }>({ retries: 0 });
  const list = useRef<FlatList<MobileMessage>>(null);
  const reducedMotion = useMobileReducedMotion();
  const detail = thread.data ?? initialConversation;
  const available = device?.state === 'online';
  const status = device ? connectionPresentation[device.state] : connectionPresentation.offline;
  const canSend = available && !!thread.data?.canSend;
  const rawMessages = thread.data?.messages;
  const messages = useMemo(() => conversationTranscript(rawMessages ?? []), [rawMessages]);
  const authoritativeEmpty = rawMessages?.length === 0 && thread.data?.olderThan === undefined;
  const terminalOutput = rawMessages?.some(message => message.role === 'system' && message.id === `terminal:${thread.ref.id}`);
  const connectionNotice = device?.state === 'connecting' ? '正在重新连接电脑。'
    : thread.error ?? (!available ? '设备离线。恢复连接后可以发送和审批。' : undefined);

  const cancelEndAlignment = useCallback(() => {
    const { frame } = alignment.current;
    if (frame !== undefined) cancelAnimationFrame(frame);
    alignment.current = { retries: 0 };
  }, []);

  useEffect(() => {
    attached.current = true;
    return () => {
      attached.current = false;
      cancelEndAlignment();
    };
  }, [cancelEndAlignment]);

  useLayoutEffect(() => {
    if (!authoritativeEmpty) return;
    // Reading position belongs to the old history. An empty page with an
    // earlier cursor can still be part of that history.
    cancelEndAlignment();
    scrollMode.current = 'follow';
    userScroll.current = false;
    dragging.current = false;
    feedSize.current.offset = 0;
    setShowLatest(false);
  }, [authoritativeEmpty, cancelEndAlignment]);

  const closeOverlay = useCallback(() => setOverlay(undefined), []);
  useEffect(() => {
    if (!dismissOverlay) return;
    const dismiss: ThreadOverlayBack = (commit = true) => {
      if (!overlay || !canShowOverlay) return dismissComposer.current?.(commit) ?? false;
      if (commit) closeOverlay();
      return true;
    };
    dismissOverlay.current = dismiss;
    return () => { if (dismissOverlay.current === dismiss) dismissOverlay.current = undefined; };
  }, [canShowOverlay, closeOverlay, dismissOverlay, overlay]);
  useEffect(() => { if (!canShowOverlay) closeOverlay(); }, [canShowOverlay, closeOverlay]);

  const openImage = useCallback((image: ImagePreview) => {
    if (!canShowOverlay) return;
    dismissComposer.current?.();
    Keyboard.dismiss();
    setOverlay(current => current ?? { kind: 'image', image });
  }, [canShowOverlay]);

  function openMessageMenu(text: string) {
    dismissComposer.current?.();
    Keyboard.dismiss();
    setOverlay({ kind: 'menu', text });
  }

  function copyMessage(text: string) {
    try {
      Clipboard.setString(text);
      AccessibilityInfo.announceForAccessibility('已复制');
    } catch { setError('无法复制，请稍后重试。'); }
    closeOverlay();
  }

  async function loadOlder() {
    if (isLoadingOlder.current || !available) return;
    setError('');
    scrollMode.current = 'reading';
    userScroll.current = true;
    cancelEndAlignment();
    isLoadingOlder.current = true;
    setLoadingOlder(true);
    try {
      await model.loadOlder(thread.ref);
    } catch (failure) {
      if (attached.current) setError(errorText(failure, '未能加载更早的消息。'));
    } finally {
      isLoadingOlder.current = false;
      if (attached.current) setLoadingOlder(false);
    }
  }

  async function reply(operation: PendingOperation, value: boolean | MobileQuestionReply) {
    if (!available || processing.current) return;
    processing.current = true;
    setPending(operation);
    setError('');
    try {
      if (operation.kind === 'approval' && typeof value === 'boolean') {
        await model.approve(thread.ref, operation.id, value);
        if (attached.current) setApprovalResults((current) => new Map(current).set(operation.id, value ? 'approved' : 'denied'));
      }
      if (operation.kind === 'answer' && typeof value !== 'boolean') {
        await model.answer(thread.ref, operation.id, value);
        const result = typeof value === 'object' && !Array.isArray(value) ? 'aborted' : 'answered';
        if (attached.current) setQuestionResults((current) => new Map(current).set(operation.id, result));
      }
    } catch (failure) {
      if (attached.current) setError(errorText(failure, operation.kind === 'approval' ? '未能提交审批结果。' : '未能提交回答。'));
    } finally {
      processing.current = false;
      if (attached.current) setPending(undefined);
    }
  }

  function endOffset() {
    const { contentHeight, viewportHeight, bottomInset } = feedSize.current;
    return Math.max(0, contentHeight + bottomInset - viewportHeight);
  }

  function reportInitialViewport() {
    if (initialViewportReady.current) return;
    initialViewportReady.current = true;
    onInitialViewportReady?.();
  }

  function scrollToEnd(animated: boolean) {
    const nativeScroll = list.current?.getNativeScrollRef();
    // FlatList.scrollToEnd estimates the last row before it is measured.
    // The underlying ScrollView scrolls to the end of its laid-out contents.
    if (nativeScroll && 'scrollToEnd' in nativeScroll && typeof nativeScroll.scrollToEnd === 'function') {
      nativeScroll.scrollToEnd({ animated });
    } else if (feedSize.current.viewportHeight > 0 && feedSize.current.contentHeight > 0) {
      list.current?.scrollToOffset({ animated, offset: endOffset() });
    }
  }

  function confirmEndAlignment() {
    const pending = alignment.current;
    if (pending.frame !== undefined || !pending.retries || scrollMode.current !== 'follow' || dragging.current || isLoadingOlder.current) return;
    pending.frame = requestAnimationFrame(() => {
      pending.frame = undefined;
      if (!attached.current || scrollMode.current !== 'follow' || dragging.current || isLoadingOlder.current) return;
      if (endOffset() - feedSize.current.offset <= END_ALIGNMENT_TOLERANCE) {
        reportInitialViewport();
        return;
      }
      pending.retries--;
      scrollToEnd(false);
      if (pending.retries) confirmEndAlignment();
      else reportInitialViewport();
    });
  }

  function trackScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentSize, contentOffset, layoutMeasurement, contentInset } = event.nativeEvent;
    feedSize.current = { contentHeight: contentSize.height, viewportHeight: layoutMeasurement.height,
      offset: contentOffset.y, bottomInset: contentInset?.bottom ?? 0 };
    const distance = endOffset() - contentOffset.y;
    if (layoutMeasurement.height > 0 && contentSize.height > 0 && distance <= END_ALIGNMENT_TOLERANCE) reportInitialViewport();
    if (scrollMode.current === 'jumping') {
      if (distance > END_ALIGNMENT_TOLERANCE) return;
      scrollMode.current = 'follow';
    }
    if (scrollMode.current === 'follow' && !userScroll.current) {
      if (distance > END_ALIGNMENT_TOLERANCE) confirmEndAlignment();
      return;
    }
    const away = distance >= LATEST_THRESHOLD;
    scrollMode.current = away ? 'reading' : 'follow';
    if (showLatest !== away) setShowLatest(away);
  }

  function jumpToLatest(animated: boolean) {
    cancelEndAlignment();
    userScroll.current = false;
    scrollMode.current = animated ? 'jumping' : 'follow';
    setShowLatest(false);
    scrollToEnd(animated);
    if (!animated) {
      alignment.current.retries = MAX_END_ALIGNMENT_RETRIES;
      confirmEndAlignment();
    }
  }

  function followLayout() {
    if (dragging.current || isLoadingOlder.current || !messages.length) return;
    if (!feedSize.current.contentHeight || !feedSize.current.viewportHeight) return;
    const fitsViewport = endOffset() <= END_ALIGNMENT_TOLERANCE;
    if (scrollMode.current === 'reading' && !fitsViewport) return;
    if (fitsViewport) reportInitialViewport();
    // The keyboard and loading media change the viewport or content height.
    // A short alignment check also allows for a final native layout pass.
    jumpToLatest(false);
  }

  const composer = (
    <ThreadComposer colors={colors} model={model} thread={thread} available={available} connecting={device?.state === 'connecting'}
      initialDraft={initialDraft} rememberDraft={rememberDraft}
      dismissOverlay={dismissComposer} error={error} setError={setError} onSent={() => jumpToLatest(false)}>
        <DetailHeader colors={colors} title={detail?.title || (thread.ref.kind === 'agent' ? '调度对话' : 'Worker 会话')}
          detail={detail?.workspaceName ? `${thread.hostName} · ${detail.workspaceName}` : thread.hostName}
          close={close} action={<Pill label={status.label} tone={status.tone} colors={colors} />} />
        {connectionNotice ? <View style={styles.noticeWrap}><Notice colors={colors} text={connectionNotice}
          error={!!thread.error && device?.state !== 'connecting'} /></View> : null}
        {thread.loading && !thread.data ? (
          <View style={styles.loading}><ActivityIndicator color={colors.accent} /><Text style={{ color: colors.muted }}>正在加载对话</Text></View>
        ) : (
          <View style={layout.fill}>
            <FlatList
              testID="thread-feed"
              overScrollMode="never"
              bounces={false}
              ref={list}
              data={messages}
              style={layout.fill}
              keyExtractor={(message, index) => message.id || String(index)}
              contentContainerStyle={styles.feed}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              onScroll={trackScroll}
              onScrollBeginDrag={() => {
                if (!messages.length) return;
                cancelEndAlignment();
                dragging.current = true;
                userScroll.current = true;
                scrollMode.current = 'reading';
              }}
              onScrollEndDrag={() => {
                dragging.current = false;
                if (endOffset() <= END_ALIGNMENT_TOLERANCE) followLayout();
              }}
              onMomentumScrollEnd={event => {
                trackScroll(event);
                if (scrollMode.current === 'jumping') jumpToLatest(false);
              }}
              onLayout={({ nativeEvent }) => {
                feedSize.current.viewportHeight = nativeEvent.layout.height;
                if (!messages.length && nativeEvent.layout.height > 0) reportInitialViewport();
                followLayout();
              }}
              onContentSizeChange={(_width, height) => {
                feedSize.current.contentHeight = height;
                followLayout();
              }}
              scrollEventThrottle={64}
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              ListHeaderComponent={thread.data?.olderThan ? <Button colors={colors} kind="secondary" style={styles.older} label={loadingOlder ? '正在加载…' : '加载更早消息'}
                onPress={() => { void loadOlder(); }} busy={loadingOlder} disabled={!available} testID="load-older" /> : null}
              ListEmptyComponent={<EmptyState colors={colors} icon="chatbubble-ellipses-outline"
                title={thread.error ? '暂时无法打开对话' : terminalOutput ? '终端输出在电脑上查看' : '这里还没有消息'}
                detail={terminalOutput ? undefined : thread.data && canSend ? '输入消息并发送，开始这段对话。' : '连接设备后可以加载会话记录。'}
                action={available && thread.error ? <Button colors={colors} kind="secondary" label="重新加载" onPress={() => {
                  void model.openThread(thread.ref).catch((failure: unknown) => setError(errorText(failure, '未能加载对话。')));
                }} /> : undefined} />}
              renderItem={({ item, index }) => <MessageRow message={item} previous={messages[index - 1]} detail={detail} hostName={thread.hostName} colors={colors}
                online={available} mediaVersion={device?.mediaVersion} pending={pending} approvalResults={approvalResults}
                questionResults={questionResults} reference={thread.ref} model={model}
                openImage={openImage} openMessageMenu={openMessageMenu}
                approve={(id, value) => { void reply({ kind: 'approval', id }, value); }} answer={(id, value) => { void reply({ kind: 'answer', id }, value); }} />}
            />
            <MotionPanel open={showLatest && !!messages.length} style={styles.latestPosition}>
              <Pressable testID="thread-jump-latest" accessibilityRole="button" accessibilityLabel="返回最新消息"
                style={({ pressed }) => [styles.latestButton, layout.hairline, layout.floating, { backgroundColor: pressed ? colors.raised : colors.page, borderColor: colors.line }]}
                onPress={() => jumpToLatest(!reducedMotion)}>
                <Glyph name="arrow-down" size={16} color={colors.text} />
                <Text style={[styles.latestText, { color: colors.text }]}>最新消息</Text>
              </Pressable>
            </MotionPanel>
          </View>
        )}
    </ThreadComposer>
  );

  return (
    <View style={layout.fill}>
      <View style={layout.fill} importantForAccessibility={overlay && canShowOverlay ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!overlay && canShowOverlay}>
        {composer}
      </View>
      <ThreadOverlays overlay={overlay} allowed={canShowOverlay} colors={colors} close={closeOverlay}
        copyText={copyMessage} selectText={text => setOverlay({ kind: 'selection', text: markdownSelectionText(text) || text })} />
    </View>
  );
}

const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const styles = StyleSheet.create({
  noticeWrap: { paddingHorizontal: 14, paddingTop: 8 },
  feed: { paddingHorizontal: 14, paddingVertical: 16, gap: 11 },
  timestamp: { textAlign: 'center', fontSize: 12, lineHeight: 16, marginBottom: 3, fontVariant: ['tabular-nums'] },
  messageRow: { gap: 7 },
  author: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 1 },
  authorName: { flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: '600' },
  messageBubble: { alignSelf: 'flex-start', maxWidth: '93%', paddingHorizontal: 12, paddingVertical: 10, borderRadius: 17, borderBottomLeftRadius: 5, gap: 5 },
  messageFile: { minHeight: 33, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, flexDirection: 'row', alignItems: 'center', gap: 5 },
  messageFileName: { flexShrink: 1, fontSize: 13, fontWeight: '600' },
  userBubble: { alignSelf: 'flex-end', borderBottomLeftRadius: 17, borderBottomRightRadius: 5 },
  systemBubble: { alignSelf: 'center', maxWidth: '100%', borderRadius: 10 },
  mediaBubble: { width: '90%' },
  richBubble: { width: '93%' },
  code: { fontFamily: mono, fontSize: 13, lineHeight: 20, paddingVertical: 8, paddingHorizontal: 9, borderRadius: 8 },
  requestCard: { padding: 13, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, gap: 8 },
  requestHeading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  requestLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
  requestTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  requestContext: { fontSize: 13, lineHeight: 19 },
  requestActions: { flexDirection: 'row', gap: 8, marginTop: 2 },
  transcriptNotice: { borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, padding: 9 },
  questionItem: { gap: 7 },
  recorded: { padding: 8, borderRadius: 8, gap: 4 },
  option: { minHeight: 46, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', padding: 9, gap: 9 },
  optionCopy: { flex: 1, gap: 3 },
  optionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  answerInput: { minHeight: 53, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, fontSize: 15, lineHeight: 22, textAlignVertical: 'top' },
  older: { alignSelf: 'center', marginBottom: 7 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  latestPosition: { position: 'absolute', end: 14, bottom: 8 },
  latestButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 5, borderRadius: 24 },
  latestText: { fontSize: 13, fontWeight: '600', lineHeight: 18 },
  overlay: { zIndex: 2, justifyContent: 'flex-end' },
  messageMenu: { margin: 12, padding: 6, borderRadius: 17, alignSelf: 'center', width: '92%', maxWidth: 380 },
  menuAction: { minHeight: 48, paddingHorizontal: 12, borderRadius: 12, flexDirection: 'row', gap: 10, alignItems: 'center' },
  menuLabel: { fontSize: 16, fontWeight: '600' },
  selectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8 },
  selection: { padding: 16, gap: 16 },
  selectionHint: { fontSize: 14, lineHeight: 20 },
  selectionText: { fontSize: 16, lineHeight: 25 },
});
