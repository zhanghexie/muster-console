import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, ActivityIndicator, Animated, Clipboard, FlatList, Keyboard, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { boardStateText, mobileBoardItem } from '@muster/mobile-protocol';
import type { MobileApproval, MobileConversation, MobileMessage, MobileMessagePart, MobileQuestion, MobileQuestionAnswer, MobileQuestionItem, MobileQuestionReply } from '@muster/mobile-protocol';
import { t } from '../i18n';
import { conversationTranscript } from '../conversationTranscript';
import type { MobileDevice, MobileModel, MobileOpenThread, MobileThreadRef } from '../model';
import { AnswerDrafts, answerScope, questionIdentity, type Answers } from './answerDrafts';
import { useTemporaryNotice } from './useTemporaryNotice';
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
const INITIAL_FEED_ROWS = 10;

type ApprovalResult = 'approved' | 'denied';
type QuestionResult = { status: 'answered'; answers: MobileQuestionAnswer[] } | { status: 'aborted' };
type PendingOperation = { kind: 'approval' | 'answer'; id: string };
type RequestPart = Extract<MobileMessagePart, { kind: 'approval' | 'question' }>;
type ThreadOverlay = { kind: 'menu' | 'selection' | 'paragraphs'; text: string } | { kind: 'image'; image: ImagePreview };

const subscribeToDeadline = (notify: () => void) => {
  const timer = setInterval(notify, 250);
  return () => clearInterval(timer);
};
const noSubscription = () => () => {};

function pendingRequest(part: MobileMessagePart, approvals: ReadonlyMap<string, ApprovalResult>, answers: ReadonlyMap<string, QuestionResult>): part is RequestPart {
  if (part.kind === 'approval') return (part.approval.state === undefined || part.approval.state === 'pending') && !approvals.has(part.approval.id);
  return part.kind === 'question' && !part.question.answered &&
    (part.question.status === undefined || part.question.status === 'pending') && !answers.has(part.question.id);
}

function ThreadFeedback({ label, colors }: { label?: string; colors: MobileColors }) {
  const previous = useRef(label);
  useLayoutEffect(() => {
    if (label) previous.current = label;
  }, [label]);
  const text = label ?? previous.current;
  return <MotionPanel open={!!label}>
    {text ? <Notice text={text} colors={colors} /> : null}
  </MotionPanel>;
}

type AnswerSession = { cache: AnswerDrafts; scope: string };
type AnswerFocus = (id: string | undefined) => void;

function RequestBody({ height, id, children, scroll, reveal }: {
  height?: number; id: string; children: ReactNode; scroll?: RefObject<ScrollView | null>; reveal?: () => void;
}) {
  if (height === undefined) return <>{children}</>;
  return <ScrollView ref={scroll} testID={`request-body-${id}`} keyboardShouldPersistTaps="handled" nestedScrollEnabled
    style={{ maxHeight: height }} onLayout={reveal} contentContainerStyle={styles.requestBody}>
    {children}
  </ScrollView>;
}

function ApprovalCard({ height, approval, result, hostName, colors, disabled, busy, respond }: {
  height?: number; approval: MobileApproval; result?: ApprovalResult; hostName: string; colors: MobileColors; disabled: boolean; busy: boolean; respond: (approved: boolean) => void;
}) {
  const state = approval.state && approval.state !== 'pending' ? approval.state : result;
  const waiting = !state;
  return (
    <View style={[height ? styles.dockedRequest : styles.requestCard, { borderColor: colors.line, backgroundColor: waiting ? colors.tint : colors.raised }]}>
      <RequestBody height={height} id={approval.id}>
        {!height && <View style={styles.requestHeading}>
          <Glyph name="shield-checkmark-outline" size={19} color={waiting ? colors.text : colors.secondary} />
          <Text style={[styles.requestLabel, { color: waiting ? colors.text : colors.secondary }]}>{waiting ? t('需要审批') :
            state === 'approved' ? t('已允许') : state === 'denied' ? t('已拒绝') : state === 'aborted' ? t('已取消') :
              state === 'timedOut' ? t('未处理 · 已超时') : t('已处理')}</Text>
        </View>}
        <Text style={[styles.requestTitle, { color: colors.text }]}>{approval.title}</Text>
        <Text style={[styles.requestContext, { color: colors.secondary }]}>{t('执行设备 · {{name}}', { name: hostName })}</Text>
        {approval.detail ? <Text style={[styles.code, { color: colors.text, backgroundColor: colors.page }]}>{approval.detail}</Text> : null}
        {approval.decision ? <Text style={[styles.requestContext, { color: colors.secondary }]}>{approval.decision}</Text> : null}
      </RequestBody>
      {waiting && (approval.canDeny !== false || approval.canApprove !== false) ? (
        <View style={styles.requestActions}>
          {approval.canDeny !== false ? <Button colors={colors} label={t('拒绝')} kind="secondary" style={layout.fill} disabled={disabled || busy}
            testID={`approval-deny-${approval.id}`} onPress={() => respond(false)} /> : null}
          {approval.canApprove !== false ? <Button colors={colors} label={t('允许')} style={layout.fill} disabled={disabled || busy}
            testID={`approval-allow-${approval.id}`} onPress={() => respond(true)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function emptyAnswer(item: MobileQuestionItem): MobileQuestionAnswer {
  return { id: item.id, selected: [], ...(item.textInput ? { custom: item.textInput.defaultValue ?? '' } : {}) };
}

function QuestionCard({ session, focusAnswer, height, question, result, hostName, colors, disabled, busy, respond }: {
  height?: number; session?: AnswerSession; focusAnswer?: AnswerFocus; question: MobileQuestion; result?: QuestionResult; hostName: string; colors: MobileColors; disabled: boolean; busy: boolean;
  respond: (answer: MobileQuestionReply, display?: MobileQuestionAnswer[]) => void;
}) {
  const structured = !!question.items?.length;
  const items: MobileQuestionItem[] = question.items?.length ? question.items : [{ id: question.id, text: question.text, options: question.options }];
  const [drafts, setDrafts] = useState<Answers>(() => session?.cache.read(session.scope, question) ?? new Map());
  useLayoutEffect(() => {
    if (session && drafts.size) session.cache.write(session.scope, question, drafts);
  }, [session, question, drafts]);
  const scroll = useRef<ScrollView>(null);
  const focused = useRef<string | undefined>(undefined);
  const positions = useRef(new Map<string, number>());
  function reveal() {
    if (!focused.current) return;
    const y = positions.current.get(focused.current);
    if (y !== undefined) scroll.current?.scrollTo({ y: Math.max(0, y - (height ?? 0) + 8), animated: false });
  }
  const draftsForCurrentItems = items.map((item) => drafts.get(item.id) ?? emptyAnswer(item));
  const answers = items.map((item, index): MobileQuestionAnswer => {
    const draft = draftsForCurrentItems[index];
    if (item.textInput) return { id: item.id, selected: [], custom: draft.custom ?? '' };
    const custom = draft.custom?.trim();
    return { id: item.id, selected: custom && !item.multiSelect ? [] : draft.selected, ...(custom ? { custom } : {}) };
  });
  const timedOut = question.status === 'timedOut';
  const aborted = question.status === 'aborted' || (question.status !== 'answered' && result?.status === 'aborted');
  const closed = timedOut || aborted || result?.status === 'answered' || question.answered || question.status === 'answered';
  const canRespond = items.every((item, index) => !!item.textInput?.allowEmpty || !!answers[index].selected.length || !!answers[index].custom?.trim());
  const review = items.length === 1 && items[0].intent?.kind === 'plan-review' && answers[0].selected.includes(items[0].intent.approve ?? '');

  return (
    <View style={[height ? styles.dockedRequest : styles.requestCard, { borderColor: colors.line, backgroundColor: closed ? colors.raised : colors.tint }]}>
      <RequestBody height={height} id={question.id} scroll={scroll} reveal={reveal}>
        {!height && <>
          <View style={styles.requestHeading}>
            <Glyph name="chatbubble-ellipses-outline" size={19} color={closed ? colors.secondary : colors.text} />
            <Text style={[styles.requestLabel, { color: closed ? colors.secondary : colors.text }]}>{timedOut
              ? (question.approval ? t('未处理 · 已超时') : t('未回答 · 已超时')) : aborted
                ? (question.abortReason === 'superseded' ? t('提问已被新消息取代') : t('提问已取消'))
                : closed ? (question.approval ? t('已处理') : t('已回答')) : (question.approval ? t('需要审批') : t('Agent 有一个问题'))}</Text>
          </View>
          <Text style={[styles.requestContext, { color: colors.secondary }]}>{t('来自 {{name}}', { name: hostName })}</Text>
        </>}
        {question.items?.length && question.text && question.text !== items[0]?.text ? <NativeMarkdown text={question.text} colors={colors} /> : null}
        {items.map((item, index) => {
          const next = draftsForCurrentItems[index];
          const editable = !closed && !disabled && !busy && !question.localOnly;
          const recorded = question.answers?.find(answer => answer.id === item.id) ??
            (result?.status === 'answered' && !aborted && !timedOut ? result.answers.find(answer => answer.id === item.id) : undefined);
          const pickedLabels = recorded?.selected.map(value => item.options?.find(option => option.value === value)?.label ?? value) ?? [];
          const recordedText = recorded?.custom === '' ? t('空文本') : recorded?.custom && !recorded.custom.trim() ? t('空白文本') : recorded?.custom;
          return (
            <View key={item.id} style={styles.questionItem} onLayout={({ nativeEvent }) => {
              const { y, height: itemHeight } = nativeEvent.layout;
              positions.current.set(item.id, y + itemHeight);
              if (focused.current === item.id) reveal();
            }}>
              {item.header ? <Text style={[styles.requestLabel, { color: colors.secondary }]}>{item.header}</Text> : null}
              <NativeMarkdown text={item.text} colors={colors} />
              {item.detail ? <NativeMarkdown text={item.detail} colors={colors} foreground={colors.secondary} /> : null}
              {closed && (pickedLabels.length || recordedText) ? <View style={[styles.recorded, { backgroundColor: colors.page }]}>
                {pickedLabels.map((label, position) => <Text key={`${position}-${label}`} style={[styles.optionLabel, { color: colors.accent }]}>{label}</Text>)}
                {recordedText ? <NativeMarkdown text={recordedText} colors={colors} /> : null}
              </View> : null}
              {!closed && !question.localOnly ? item.options?.map((option) => {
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
              {!closed && !question.localOnly ? (
                <TextInput testID={`question-input-${question.id}-${item.id}`} accessibilityLabel={t('回答{{question}}', { question: item.text })} editable={editable}
                  {...inputColors(colors)}
                  onFocus={() => { focused.current = item.id; focusAnswer?.(question.id); reveal(); }}
                  onBlur={() => { if (focused.current === item.id) { focused.current = undefined; focusAnswer?.(undefined); } }}
                  value={next.custom ?? ''} onChangeText={(custom) => setDrafts((current) => {
                    const draft = current.get(item.id) ?? emptyAnswer(item);
                    return new Map(current).set(item.id, { ...draft, selected: !item.multiSelect && custom.trim() ? [] : draft.selected, custom });
                  })}
                  placeholder={item.textInput?.placeholder || (item.options?.length ? t('输入自己的回答') : t('输入回答'))} placeholderTextColor={colors.muted}
                  multiline={item.textInput ? (item.textInput.multiline ?? true) : false} maxLength={QUESTION_INPUT_LIMIT}
                  style={[styles.answerInput, !!height && { maxHeight: Math.min(height, 128) }, { color: colors.text, borderColor: colors.line, backgroundColor: colors.page }]} />
              ) : null}
            </View>
          );
        })}
        {!closed && question.localOnly ? <Text style={[styles.requestContext, { color: colors.secondary }]}>{t('请在宿主电脑上处理此请求。')}</Text> : null}
      </RequestBody>
      {!closed && !question.localOnly ? <View style={styles.requestActions}>
        {question.canAbort ? <Button colors={colors} label={t('取消提问')} kind="secondary" style={layout.fill} testID={`question-abort-${question.id}`}
          disabled={disabled || busy} onPress={() => respond({ abort: true })} /> : null}
        <Button colors={colors} label={busy ? t('正在提交…') : review ? t('批准计划') : t('提交回答')} icon="checkmark-outline" style={layout.fill}
          testID={`question-submit-${question.id}`} disabled={!canRespond || disabled} busy={busy}
          onPress={() => respond(structured ? answers : answers[0].selected[0] || answers[0].custom || '', answers)} />
      </View> : null}
    </View>
  );
}

function requestId(part: RequestPart) {
  return part.kind === 'approval' ? part.approval.id : part.question.id;
}

function MobilePendingCard({ session, focusAnswer, composing, resume, part, available, colors, height, hostName, pending, reply, visible }: {
  session?: AnswerSession; focusAnswer: AnswerFocus; composing: boolean; resume: () => void; part: RequestPart; available: boolean; colors: MobileColors; height: number; hostName: string;
  pending?: PendingOperation; reply: (operation: PendingOperation, value: boolean | MobileQuestionReply, display?: MobileQuestionAnswer[]) => Promise<void>;
  visible: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const expanded = !composing && !collapsed;
  // The composer shell and multi-request controls have already been measured
  // or reserved. Leave room for the header, summary, actions and feed above.
  const bodyHeight = height ? Math.min(300, Math.max(68, height - 212), Math.max(88, height * 0.44)) : 240;
  const card = part.kind === 'approval' ? part.approval : part.question;
  const deadlineAt = card.deadlineAt;
  const remaining = useSyncExternalStore(visible && deadlineAt !== undefined ? subscribeToDeadline : noSubscription,
    () => deadlineAt === undefined ? undefined : Math.max(0, Math.ceil((deadlineAt - Date.now()) / 1000)));
  const countdown = remaining === undefined ? undefined :
    `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`;
  const title = part.kind === 'approval' ? part.approval.title : part.question.text;
  const id = requestId(part);
  useLayoutEffect(() => {
    if (remaining === 0) session?.cache.forget(session.scope, id);
  }, [session, id, remaining]);
  const heading = part.kind === 'approval' || part.question.approval ? t('需要审批') : t('待答复');
  const locked = !available || remaining === 0 || !!pending;
  return <View style={[styles.requestDockCard, { backgroundColor: colors.raised, borderColor: colors.line }, !visible && styles.requestHidden]}>
    <Pressable testID={`request-summary-${id}`} accessibilityRole="button" accessibilityState={{ expanded }}
      style={styles.requestSummary} onPress={() => { focusAnswer(undefined); resume(); setCollapsed(expanded); }}>
      <Text numberOfLines={1} style={[styles.requestSummaryText, { color: colors.text }]}>{expanded ? heading : title}</Text>
      {countdown ? <Text testID={`request-countdown-${id}`} style={[styles.requestCountdown, { color: colors.secondary }]}>{t('剩余 {{time}}', { time: countdown })}</Text> : null}
      <Glyph name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.muted} />
    </Pressable>
    <MotionPanel open={expanded} keepMounted>
      {part.kind === 'approval' ? <ApprovalCard height={bodyHeight} approval={part.approval} hostName={hostName} colors={colors}
          disabled={locked} busy={pending?.id === id} respond={value => { void reply({ kind: 'approval', id }, value); }} /> :
          <QuestionCard height={bodyHeight} session={session} focusAnswer={focusAnswer}
            key={remaining === 0 ? `expired-${id}` : questionIdentity(part.question)} question={part.question} hostName={hostName} colors={colors}
            disabled={locked} busy={pending?.id === id} respond={(value, display) => { void reply({ kind: 'answer', id }, value, display); }} />}
    </MotionPanel>
  </View>;
}

function MobilePendingRequests({ requests, ...props }: Omit<Parameters<typeof MobilePendingCard>[0], 'part' | 'visible'> & {
  requests: RequestPart[];
}) {
  const [preferred, setPreferred] = useState<string>();
  const [navigationHeight, setNavigationHeight] = useState(48);
  if (!requests.length) return null;
  const selected = Math.max(0, requests.findIndex(part => requestId(part) === preferred));
  const { colors } = props;
  return <View testID="composer-pending-requests" style={styles.pendingRequests}>
    {requests.length > 1 && !props.composing ? <View style={styles.requestNavigation}
      onLayout={event => setNavigationHeight(Math.ceil(event.nativeEvent.layout.height))}>
      <Text style={[styles.requestContext, { color: colors.secondary }]}>{t('{{n}} 条待处理请求', { n: requests.length })}</Text>
      <Button colors={colors} kind="secondary" label={t('上一条')} disabled={selected === 0} onPress={() => { Keyboard.dismiss(); setPreferred(requestId(requests[selected - 1])); }} />
      <Button colors={colors} kind="secondary" label={t('下一条')} disabled={selected === requests.length - 1} onPress={() => { Keyboard.dismiss(); setPreferred(requestId(requests[selected + 1])); }} />
    </View> : null}
    {requests.map((part, index) => <MobilePendingCard key={part.kind + requestId(part)} part={part} visible={selected === index}
      {...props} height={props.height && Math.max(1, props.height - (requests.length > 1 ? navigationHeight + 4 : 0))} />)}
  </View>;
}

function MessageRow({ message, previous, detail, hostName, colors, online, mediaVersion, approvalResults, questionResults, reference, model,
  openImage, openMessageMenu }: {
  message: MobileMessage; previous?: MobileMessage; detail?: MobileConversation; hostName: string; colors: MobileColors; online: boolean;
  mediaVersion?: number;
  approvalResults: ReadonlyMap<string, ApprovalResult>; questionResults: ReadonlyMap<string, QuestionResult>; reference: MobileThreadRef; model: MobileModel;
  openImage: (image: ImagePreview) => void; openMessageMenu: (text: string) => void;
}) {
  const user = message.role === 'user';
  const system = message.role === 'system';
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
          <Text numberOfLines={1} style={[styles.authorName, { color: colors.secondary }]}>{detail?.target.kind === 'agent' ? t('调度 Agent') : (detail?.title || 'Worker')}</Text>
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
          result={approvalResults.get(part.approval.id)} hostName={hostName} colors={colors} disabled busy={false} respond={() => {}} />;
        if (part.kind === 'question') return <QuestionCard key={`question-${part.question.id}`} question={part.question}
          result={questionResults.get(part.question.id)} hostName={hostName} colors={colors} disabled busy={false} respond={() => {}} />;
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
  selectText: (text: string, mode: 'selection' | 'paragraphs') => void; copyText: (text: string) => void;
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
      : content.kind !== 'menu' ? <View style={[layout.fill, { backgroundColor: colors.page }]}>
        <View style={styles.selectionHeader}>
          <Text accessibilityRole="header" style={[styles.menuLabel, layout.fill, { color: colors.text }]}>{content.kind === 'selection' ? t('选择文本') : t('按段复制')}</Text>
          <IconButton colors={colors} label={t('关闭文本选择')} icon="close" onPress={close} />
        </View>
        {content.kind === 'selection' ? <ScrollView bounces={false} overScrollMode="never" contentContainerStyle={styles.selection}>
          <Text style={[styles.selectionHint, { color: colors.secondary }]}>{t('长按文字，然后拖动手柄选择要复制的内容。')}</Text>
          <Text testID="thread-selectable-text" selectable selectionColor={colors.selection}
            style={[styles.selectionText, { color: colors.text }]}>{content.text}</Text>
        </ScrollView> : <FlatList bounces={false} overScrollMode="never" contentContainerStyle={styles.selection}
          data={content.text.split(/\n+/).filter(line => line.trim())} keyExtractor={(_, index) => String(index)}
          renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => copyText(item)}
            accessibilityLabel={t('复制段落，{{text}}', { text: item })}
            style={({ pressed }) => [styles.menuAction, { backgroundColor: pressed ? colors.pressed : colors.raised }]}>
            <Text style={[layout.fill, styles.selectionText, { color: colors.text }]}>{item}</Text>
            <Glyph name="copy-outline" size={18} color={colors.secondary} />
          </Pressable>} />}
      </View> : <>
        <Pressable testID="thread-message-menu-dismiss" accessibilityRole="button" accessibilityLabel={t('关闭消息菜单')} onPress={close}
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.text, opacity: 0.14 }]} />
        <View accessibilityRole="menu" style={[styles.messageMenu, layout.hairline, layout.floating, { backgroundColor: colors.page, borderColor: colors.line }]}>
          <Pressable accessibilityRole="menuitem" onPress={() => copyText(content.text)}
            style={({ pressed }) => [styles.menuAction, pressed && { backgroundColor: colors.pressed }]}>
            <Glyph name="copy-outline" size={20} color={colors.text} />
            <Text style={[styles.menuLabel, { color: colors.text }]}>{t('复制')}</Text>
          </Pressable>
          <Pressable accessibilityRole="menuitem" onPress={() => selectText(content.text, 'selection')}
            style={({ pressed }) => [styles.menuAction, pressed && { backgroundColor: colors.pressed }]}>
            <Glyph name="text-outline" size={20} color={colors.text} />
            <Text style={[styles.menuLabel, { color: colors.text }]}>{t('选择文本')}</Text>
          </Pressable>
          {content.text.includes('\n') ? <Pressable accessibilityRole="menuitem" onPress={() => selectText(content.text, 'paragraphs')}
            style={({ pressed }) => [styles.menuAction, pressed && { backgroundColor: colors.pressed }]}>
            <Glyph name="list-outline" size={20} color={colors.text} />
            <Text style={[styles.menuLabel, { color: colors.text }]}>{t('按段复制')}</Text>
          </Pressable> : null}
        </View>
      </>}
  </Animated.View>;
}

export function ThreadScreen({ answerDrafts, colors, close, model, thread, device, initialConversation, initialDraft, rememberDraft, dismissOverlay, onInitialViewportReady }: {
  colors: MobileColors; close: () => void; model: MobileModel; thread: MobileOpenThread; device?: MobileDevice; initialConversation?: MobileConversation;
  initialDraft: string; rememberDraft: (value: string) => void; dismissOverlay?: RefObject<ThreadOverlayBack | undefined>;
  answerDrafts?: AnswerDrafts; onInitialViewportReady?: () => void;
}) {
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [editingAnswer, setEditingAnswer] = useState<string>();
  const [pending, setPending] = useState<PendingOperation | undefined>();
  const [error, setError] = useState('');
  const [showLatest, setShowLatest] = useState(false);
  const [copyNotice, setCopyNotice] = useTemporaryNotice<object>(1800);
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
  const board = detail && mobileBoardItem(detail);
  const available = device?.state === 'online';
  const status = device ? connectionPresentation[device.state] : connectionPresentation.offline;
  const canSend = available && !!thread.data?.canSend;
  const rawMessages = thread.data?.messages;
  const projected = useMemo(() => conversationTranscript(rawMessages ?? []), [rawMessages]);
  const { requests, messages } = useMemo(() => {
    const requests: RequestPart[] = [];
    const messages = projected.flatMap(message => {
      const parts = message.parts?.filter(part => {
        if (!pendingRequest(part, approvalResults, questionResults)) return true;
        requests.push(part);
        return false;
      });
      return parts?.length || message.images?.length || message.attachments?.length ? [{ ...message, parts }] : [];
    });
    return { requests, messages };
  }, [projected, approvalResults, questionResults]);
  const scope = answerScope(thread.ref, device?.mediaVersion);
  const session = useMemo(() => answerDrafts && canShowOverlay && device ? { cache: answerDrafts, scope } : undefined,
    [answerDrafts, canShowOverlay, scope, device?.id]);
  useLayoutEffect(() => {
    if (rawMessages || !canShowOverlay) answerDrafts?.reconcile(scope, canShowOverlay
      ? requests.flatMap(part => part.kind === 'question' ? [part.question] : []) : []);
  }, [answerDrafts, canShowOverlay, rawMessages, requests, scope]);
  // Freeze the initial window for this feed. VirtualizedList otherwise begins
  // with the oldest rows and its native content end may not include the tail.
  const initialRowIndex = useRef<number | undefined>(undefined);
  const laidOutLatest = useRef<string | undefined>(undefined);
  if (!messages.length) initialRowIndex.current = undefined;
  else if (initialRowIndex.current === undefined) initialRowIndex.current = Math.max(0, messages.length - INITIAL_FEED_ROWS);
  const latestRowKey = messages.length ? messages[messages.length - 1].id || String(messages.length - 1) : undefined;
  const authoritativeEmpty = rawMessages?.length === 0 && thread.data?.olderThan === undefined;
  const terminalOutput = rawMessages?.some(message => message.role === 'system' && message.id === `terminal:${thread.ref.id}`);
  const connectionNotice = device?.state === 'connecting' ? t('正在重新连接电脑。')
    : thread.error ?? (!available ? t('设备离线。恢复连接后可以发送和审批。') : undefined);
  const turnLabel = requests.length ? undefined
    : thread.turnState === 'processing' ? t('处理中…')
    : thread.turnState === 'background' ? t('调度正在后台处理')
    : thread.turnState === 'waiting' ? t('等待你的操作，请查看电脑。')
    : thread.delivery === 'queued' && thread.ref.kind === 'worker' ? t('已加入桌面邮箱队列')
    : thread.delivery === 'sent' ? t('已发出') : undefined;
  const queueLabel = thread.ref.kind !== 'agent' ? undefined
    : thread.delivery === 'queued' ? t('已发出，排队中')
    : thread.queuedCount ? t('{{n}} 条消息排队中', { n: thread.queuedCount }) : undefined;
  const feedbackLabel = [turnLabel, queueLabel].filter(Boolean).join(' · ') || undefined;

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
      // Android 13+ displays the system clipboard overlay.
      if (Platform.OS !== 'android' || Number(Platform.Version) < 33) setCopyNotice({});
      AccessibilityInfo.announceForAccessibility(t('已复制'));
    } catch { setError(t('无法复制，请稍后重试。')); }
    closeOverlay();
  }

  async function loadOlder() {
    if (isLoadingOlder.current || !available) return;
    setError('');
    scrollMode.current = 'reading';
    userScroll.current = false;
    cancelEndAlignment();
    isLoadingOlder.current = true;
    setLoadingOlder(true);
    try {
      await model.loadOlder(thread.ref);
    } catch (failure) {
      if (attached.current) setError(errorText(failure, t('未能加载更早的消息。')));
    } finally {
      isLoadingOlder.current = false;
      if (attached.current) setLoadingOlder(false);
    }
  }

  async function reply(operation: PendingOperation, value: boolean | MobileQuestionReply, display?: MobileQuestionAnswer[]) {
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
        answerDrafts?.forget(scope, operation.id);
        const result: QuestionResult = typeof value === 'object' && !Array.isArray(value) ? { status: 'aborted' } : {
          status: 'answered',
          answers: display ?? (Array.isArray(value) ? value : [{ id: operation.id, selected: [], custom: value }])
        };
        if (attached.current) setQuestionResults((current) => new Map(current).set(operation.id, result));
      }
    } catch (failure) {
      if (attached.current) setError(errorText(failure, operation.kind === 'approval' ? t('未能提交审批结果。') : t('未能提交回答。')));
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
    if (latestRowKey !== undefined && laidOutLatest.current !== latestRowKey) return;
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
    // Native layout changes also emit scroll events. Only a user gesture can
    // change whether this viewport follows or stays in history.
    if (!userScroll.current) return;
    const away = distance >= LATEST_THRESHOLD;
    scrollMode.current = away ? 'reading' : 'follow';
    setShowLatest(away);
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
      answering={!!editingAnswer && requests.some(part => part.kind === 'question' && part.question.id === editingAnswer)}
      requests={(height, composing, resume) => <>
        {available && !thread.error && (thread.turnState || thread.delivery || thread.queuedCount !== undefined)
          ? <ThreadFeedback label={feedbackLabel} colors={colors} /> : null}
        <MobilePendingRequests session={session} focusAnswer={setEditingAnswer} composing={composing} resume={resume} requests={requests} available={available} colors={colors} height={height}
          hostName={thread.hostName} pending={pending} reply={reply} />
      </>}
      dismissOverlay={dismissComposer} error={error} setError={setError} onSent={() => jumpToLatest(false)}>
      {bottomClearance => <>
        <DetailHeader colors={colors} title={detail?.title || (thread.ref.kind === 'agent' ? t('调度对话') : t('Worker 会话'))}
          detail={[board && t(boardStateText[board.state]), thread.hostName, detail?.workspaceName !== detail?.title && detail?.workspaceName].filter(Boolean).join(' · ')}
          close={close} action={<Pill label={t(status.label)} tone={status.tone} colors={colors} />} />
        {connectionNotice ? <View style={styles.noticeWrap}><Notice colors={colors} text={connectionNotice}
          error={!!thread.error && device?.state !== 'connecting'} /></View> : null}
        {thread.loading && !thread.data ? (
          <View style={styles.loading}><ActivityIndicator color={colors.accent} /><Text style={{ color: colors.muted }}>{t('正在加载对话')}</Text></View>
        ) : (
          <View style={layout.fill}>
            <FlatList
              key={messages.length ? 'messages' : 'empty'}
              testID="thread-feed"
              overScrollMode="never"
              bounces={false}
              ref={list}
              data={messages}
              initialNumToRender={INITIAL_FEED_ROWS}
              initialScrollIndex={initialRowIndex.current ? initialRowIndex.current : undefined}
              onScrollToIndexFailed={() => { followLayout(); }}
              style={layout.fill}
              keyExtractor={(message, index) => message.id || String(index)}
              contentContainerStyle={[styles.feed, { paddingBottom: feedPadding + bottomClearance }]}
              scrollIndicatorInsets={{ bottom: bottomClearance }}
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
              onScrollEndDrag={event => {
                if (event.nativeEvent.contentSize && event.nativeEvent.contentOffset && event.nativeEvent.layoutMeasurement) trackScroll(event);
                dragging.current = false;
                userScroll.current = false;
                if (endOffset() <= END_ALIGNMENT_TOLERANCE) followLayout();
              }}
              onMomentumScrollBegin={() => {
                if (scrollMode.current !== 'jumping') userScroll.current = true;
              }}
              onMomentumScrollEnd={event => {
                trackScroll(event);
                userScroll.current = false;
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
              ListHeaderComponent={thread.data?.olderThan ? <Button colors={colors} kind="secondary" style={styles.older} label={loadingOlder ? t('正在加载…') : t('加载更早消息')}
                onPress={() => { void loadOlder(); }} busy={loadingOlder} disabled={!available} testID="load-older" /> : null}
              ListEmptyComponent={<EmptyState colors={colors} icon="chatbubble-ellipses-outline"
                title={thread.error ? t('暂时无法打开对话') : terminalOutput ? t('终端输出在电脑上查看') : t('这里还没有消息')}
                detail={terminalOutput ? undefined : thread.data && canSend ? t('输入消息并发送，开始这段对话。') : t('连接设备后可以加载会话记录。')}
                action={available && thread.error ? <Button colors={colors} kind="secondary" label={t('重新加载')} onPress={() => {
                  void model.openThread(thread.ref).catch((failure: unknown) => setError(errorText(failure, t('未能加载对话。'))));
                }} /> : undefined} />}
              renderItem={({ item, index }) => <View testID={index === messages.length - 1 ? 'thread-latest-row' : undefined} onLayout={index === messages.length - 1 ? () => {
                laidOutLatest.current = item.id || String(index);
                followLayout();
              } : undefined}>
                <MessageRow message={item} previous={messages[index - 1]} detail={detail} hostName={thread.hostName} colors={colors}
                  online={available} mediaVersion={device?.mediaVersion} approvalResults={approvalResults}
                  questionResults={questionResults} reference={thread.ref} model={model}
                  openImage={openImage} openMessageMenu={openMessageMenu} />
              </View>}
            />
            <MotionPanel open={showLatest && !!messages.length} style={[styles.latestPosition, { bottom: bottomClearance + 8 }]}>
              <Pressable testID="thread-jump-latest" accessibilityRole="button" accessibilityLabel={t('返回最新消息')}
                style={({ pressed }) => [styles.latestButton, layout.hairline, layout.floating, { backgroundColor: pressed ? colors.raised : colors.page, borderColor: colors.line }]}
                onPress={() => jumpToLatest(!reducedMotion)}>
                <Glyph name="arrow-down" size={16} color={colors.text} />
                <Text style={[styles.latestText, { color: colors.text }]}>{t('最新消息')}</Text>
              </Pressable>
            </MotionPanel>
          </View>
        )}
      </>}
    </ThreadComposer>
  );

  return (
    <View style={layout.fill}>
      <View style={layout.fill} importantForAccessibility={overlay && canShowOverlay ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={!!overlay && canShowOverlay}>
        {composer}
      </View>
      <MotionPanel open={!!copyNotice && canShowOverlay} style={styles.copyNotice}>
        <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          style={[styles.copyBadge, { backgroundColor: colors.action }]}>
          <Glyph name="checkmark-outline" size={18} color={colors.onAction} />
          <Text style={[styles.optionLabel, { color: colors.onAction }]}>{t('已复制')}</Text>
        </View>
      </MotionPanel>
      <ThreadOverlays overlay={overlay} allowed={canShowOverlay} colors={colors} close={closeOverlay}
        copyText={copyMessage} selectText={(text, kind) => setOverlay({ kind, text: markdownSelectionText(text) || text })} />
    </View>
  );
}

const mono = Platform.OS === 'ios' ? 'Menlo' : 'monospace';
const feedPadding = 16;
const styles = StyleSheet.create({
  noticeWrap: { paddingHorizontal: 14, paddingTop: 8 },
  feed: { paddingHorizontal: 14, paddingTop: feedPadding, gap: 11 },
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
  dockedRequest: { paddingHorizontal: 10, paddingBottom: 10, gap: 6 },
  requestBody: { paddingVertical: 6, gap: 8 },
  requestCard: { padding: 13, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, gap: 8 },
  requestHeading: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  requestLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
  requestTitle: { fontSize: 16, lineHeight: 22, fontWeight: '700' },
  requestContext: { flexShrink: 1, fontSize: 13, lineHeight: 19 },
  requestActions: { flexDirection: 'row', gap: 8, marginTop: 2 },
  pendingRequests: { gap: 4 },
  requestNavigation: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'space-between' },
  requestDockCard: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  requestSummary: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 8 },
  requestSummaryText: { flex: 1, minWidth: 0, fontSize: 14, fontWeight: '600' },
  requestCountdown: { fontSize: 13, fontVariant: ['tabular-nums'] },
  requestHidden: { display: 'none' },
  transcriptNotice: { borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, padding: 9 },
  questionItem: { gap: 7 },
  recorded: { padding: 8, borderRadius: 8, gap: 4 },
  option: { minHeight: 46, borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', padding: 9, gap: 9 },
  optionCopy: { flex: 1, gap: 3 },
  optionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  answerInput: { minHeight: 53, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, fontSize: 15, lineHeight: 22, textAlignVertical: 'top' },
  older: { alignSelf: 'center', marginBottom: 7 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10 },
  latestPosition: { position: 'absolute', end: 14 },
  latestButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 5, borderRadius: 24 },
  latestText: { fontSize: 13, fontWeight: '600', lineHeight: 18 },
  overlay: { zIndex: 2, justifyContent: 'flex-end' },
  messageMenu: { margin: 12, padding: 6, borderRadius: 17, alignSelf: 'center', width: '92%', maxWidth: 380 },
  menuAction: { minHeight: 48, paddingHorizontal: 12, borderRadius: 12, flexDirection: 'row', gap: 10, alignItems: 'center' },
  menuLabel: { fontSize: 16, fontWeight: '600' },
  copyNotice: { position: 'absolute', top: 72, alignSelf: 'center' },
  copyBadge: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 9, paddingHorizontal: 16, borderRadius: 20 },
  selectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8 },
  selection: { padding: 16, gap: 16 },
  selectionHint: { fontSize: 14, lineHeight: 20 },
  selectionText: { fontSize: 16, lineHeight: 25 },
});
