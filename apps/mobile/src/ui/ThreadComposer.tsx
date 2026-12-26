import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ActivityIndicator, Keyboard, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { t } from '../i18n';
import { attachmentIssue, pickAttachments, type AttachmentSource } from '../attachments';
import { MOBILE_DRAFT_TEXT_LIMIT, type MobileModel, type MobileOpenThread } from '../model';
import { AttachmentTray, ComposerAction, DraftAttachments, ModelChooser } from './ComposerTools';
import { FrostedBackdrop, FrostedSurface } from './FrostedSurface';
import { MobileKeyboardArea, useMobileKeyboardVisible } from './MobileKeyboardArea';
import { Glyph, Notice, errorText } from './Primitives';
import { inputColors, layout, type MobileColors } from './theme';

export type ThreadOverlayBack = (commit?: boolean) => boolean;

const composerRadius = 22;
const initialComposerHeight = 65;

export function ThreadComposer({ children, colors, model, thread, available, connecting, initialDraft, rememberDraft, dismissOverlay,
  error, setError, onSent, requests, answering }: {
  children: (bottomClearance: number) => ReactNode;
  colors: MobileColors;
  model: MobileModel;
  thread: MobileOpenThread;
  available: boolean;
  connecting: boolean;
  initialDraft: string;
  rememberDraft: (value: string) => void;
  dismissOverlay?: RefObject<ThreadOverlayBack | undefined>;
  error: string;
  setError: (value: string) => void;
  onSent: () => void;
  answering?: boolean;
  requests?: (availableHeight: number, composing: boolean, resume: () => void) => ReactNode;
}) {
  const [editedDraft, setDraft] = useState<string>();
  const draftReady = thread.attachmentDraftReady !== false;
  const draft = draftReady ? (editedDraft ?? initialDraft) : '';
  const [sending, setSending] = useState(false);
  const [picking, setPicking] = useState(false);
  const [menu, setMenu] = useState<'models' | 'attachments'>();
  const [changingModel, setChangingModel] = useState<string>();
  const [modelError, setModelError] = useState('');
  const [bottomClearance, setBottomClearance] = useState(initialComposerHeight);
  const keyboardVisible = useMobileKeyboardVisible();
  const [composing, setComposing] = useState(false);
  const hideMessage = answering && keyboardVisible && !composing;
  const [shellHeight, setShellHeight] = useState(initialComposerHeight);
  const [availableHeight, setAvailableHeight] = useState(0);
  const backdrop = useRef<View>(null);
  const holdDraft = useRef<{ text: string } | undefined>(undefined);
  const attached = useRef(true);
  const isSending = useRef(false);
  const isPicking = useRef(false);
  const isChangingModel = useRef(false);
  const canSend = available && !!thread.data?.canSend;
  const composer = thread.data?.composer;
  const options = composer?.models ?? [];
  const selectedModel = options.find(option => option.id === (composer?.modelId ?? 'default'));
  const hasModels = !!options.length && !!model.setModel;
  const limits = composer?.attachments;
  const hasAttachments = !!limits && !!model.rememberDraftAttachments;
  const attachments = draftReady ? (model.draftAttachments?.(thread.ref) ?? []) : [];
  const canAddFiles = !!limits && attachments.length < limits.maxFiles;
  const acceptsImages = selectedModel?.acceptsImages !== false;
  const attachmentError = attachments.length && limits ? attachmentIssue(attachments, limits, acceptsImages) : undefined;
  const composerError = error || thread.attachmentDraftError || thread.draftSaveError || attachmentError;
  const busy = sending || picking || !!changingModel;
  const toolsDisabled = !canSend || busy;
  const canWaitToSendText = connecting && !attachments.length && !!thread.data?.canSend;
  const sendReady = draftReady && (canSend || canWaitToSendText) && !busy && !attachmentError && !!(draft.trim() || attachments.length);
  const chooserOpen = menu === 'models' && hasModels;
  const trayOpen = menu === 'attachments' && hasAttachments;

  useEffect(() => {
    attached.current = true;
    return () => { attached.current = false; };
  }, []);

  useEffect(() => {
    if ((!chooserOpen && !trayOpen) || !dismissOverlay) return;
    const dismiss: ThreadOverlayBack = (commit = true) => {
      if (commit) setMenu(undefined);
      return true;
    };
    dismissOverlay.current = dismiss;
    return () => { if (dismissOverlay.current === dismiss) dismissOverlay.current = undefined; };
  }, [chooserOpen, trayOpen, dismissOverlay]);

  function updateDraft(value: string) {
    holdDraft.current = { text: value };
    setDraft(value);
    rememberDraft(value);
  }

  function showModels() {
    Keyboard.dismiss();
    setModelError('');
    setMenu('models');
  }

  function toggleTray() {
    if (!trayOpen) { Keyboard.dismiss(); setComposing(true); }
    setMenu(trayOpen ? undefined : 'attachments');
  }

  async function changeModel(modelId: string) {
    if (!canSend || !model.setModel || isChangingModel.current) return;
    if (modelId === selectedModel?.id) { setMenu(undefined); return; }
    isChangingModel.current = true;
    setChangingModel(modelId);
    setModelError('');
    setError('');
    try {
      await model.setModel(thread.ref, modelId);
      if (attached.current) setMenu(undefined);
    } catch (failure) {
      if (attached.current) setModelError(errorText(failure, t('未能切换模型，请重试。')));
    } finally {
      isChangingModel.current = false;
      if (attached.current) setChangingModel(undefined);
    }
  }

  async function pick(source: AttachmentSource) {
    if (!draftReady || !canSend || !limits || !canAddFiles || (source !== 'files' && !acceptsImages) ||
        isPicking.current || isSending.current || isChangingModel.current) return;
    isPicking.current = true;
    setPicking(true);
    setMenu(undefined);
    setError('');
    let saving = false;
    try {
      const chosen = await pickAttachments(source, limits.maxFiles - attachments.length);
      if (!attached.current || !chosen.length) return;
      const next = [...attachments, ...chosen];
      const issue = attachmentIssue(next, limits, acceptsImages);
      if (issue) setError(issue);
      else {
        saving = true;
        await model.rememberDraftAttachments?.(thread.ref, next);
      }
    } catch (failure) {
      if (attached.current) setError(errorText(failure, saving ? t('附件草稿未能保存，请重试添加。') : t('无法打开手机上的文件，请重试。')));
    } finally {
      isPicking.current = false;
      if (attached.current) setPicking(false);
    }
  }

  async function removeAttachment(id: string) {
    if (!draftReady || isPicking.current || isSending.current) return;
    isPicking.current = true;
    setPicking(true);
    setError('');
    try {
      await model.rememberDraftAttachments?.(thread.ref, attachments.filter(file => file.id !== id));
    } catch (failure) {
      if (attached.current) setError(errorText(failure, t('附件草稿未能更新，请重试移除。')));
    } finally {
      isPicking.current = false;
      if (attached.current) setPicking(false);
    }
  }

  async function send() {
    const submitted = holdDraft.current;
    const sentDraft = submitted?.text ?? initialDraft;
    const text = sentDraft.trim();
    // An enabled Pressable can release after a route change. Let the
    // controller settle that text send using its bounded handover wait.
    const canSubmit = attachments.length ? canSend : !!thread.data?.canSend;
    if (!draftReady || isSending.current || isPicking.current || isChangingModel.current || !canSubmit || attachmentError ||
        (!text && !attachments.length)) return;
    setError('');
    setMenu(undefined);
    isSending.current = true;
    setSending(true);
    try {
      if (attachments.length) await model.send(thread.ref, text, attachments);
      else await model.send(thread.ref, text);
      if (attached.current) {
        if (holdDraft.current === submitted) {
          holdDraft.current = undefined;
          setDraft(undefined);
        }
        onSent();
      }
    } catch (failure) {
      if (attached.current) setError(errorText(failure, t('未能发送消息，草稿已保留。')));
    } finally {
      isSending.current = false;
      if (attached.current) setSending(false);
    }
  }

  return (
    <View style={layout.fill}>
      <MobileKeyboardArea accessibilityElementsHidden={chooserOpen} importantForAccessibility={chooserOpen ? 'no-hide-descendants' : 'auto'}>
        <View style={layout.fill} onLayout={event => setAvailableHeight(event.nativeEvent.layout.height)}>
          <FrostedBackdrop ref={backdrop} style={layout.fill}>
            {children(bottomClearance)}
          </FrostedBackdrop>
          <View testID="composer-dock" pointerEvents="box-none" style={styles.area}
            onLayout={event => setBottomClearance(Math.ceil(event.nativeEvent.layout.height))}>
            {composerError ? <Notice colors={colors} text={composerError} error /> : null}
            {requests?.(availableHeight ? Math.max(1, availableHeight - shellHeight) : 0, composing, () => {
              Keyboard.dismiss();
              setMenu(undefined);
              setComposing(false);
            })}
            <View testID="composer-shell" pointerEvents="box-none"
              onLayout={({ nativeEvent }) => {
                // Keep the last measured clearance for the feed while answering.
                if (nativeEvent.layout.height > 0) setShellHeight(Math.ceil(nativeEvent.layout.height));
              }}
              style={[styles.shell, layout.hairline, layout.navigation, { borderColor: colors.line }, hideMessage && styles.hidden]}>
              <FrostedSurface backdrop={backdrop} colors={colors} radius={composerRadius} />
              <DraftAttachments colors={colors} attachments={attachments} disabled={sending || picking} remove={id => { void removeAttachment(id); }} />
              <View style={styles.inputRow}>
                {hasModels ? <ComposerAction colors={colors} label={t('切换模型，{{name}}', { name: selectedModel?.label ?? t('默认模型') })} icon="hardware-chip-outline"
                  testID="composer-model" onPress={showModels} disabled={toolsDisabled} expanded={chooserOpen} /> : null}
                <TextInput testID="composer-input" accessibilityLabel={t('消息')} value={draft} onChangeText={updateDraft} maxLength={MOBILE_DRAFT_TEXT_LIMIT}
                  {...inputColors(colors)}
                  underlineColorAndroid="transparent"
                  onFocus={() => { setComposing(true); if (trayOpen) setMenu(undefined); }}
                  placeholder={available ? (thread.data && !canSend ? t('只读会话') : t('输入消息')) : t('连接设备后发送')} placeholderTextColor={colors.secondary}
                  multiline scrollEnabled editable={canSend && draftReady} autoCorrect={false} autoCapitalize="sentences"
                  style={[styles.input, { color: colors.text }, availableHeight > 0 && { maxHeight: Math.max(52, Math.min(134, availableHeight * 0.24)) }]} />
                {hasAttachments ? <ComposerAction colors={colors} label={trayOpen ? t('关闭附件') : t('添加附件')} icon={trayOpen ? 'close' : 'add'}
                  testID="composer-add-attachment" onPress={toggleTray} expanded={trayOpen}
                  disabled={!trayOpen && (!draftReady || toolsDisabled || !canAddFiles)}
                  hint={canAddFiles ? undefined : t('移除一个待发附件后可以继续添加')} /> : null}
                <Pressable testID="send-message" accessibilityRole="button" accessibilityLabel={sending && attachments.length ? t('正在发送附件') : t('发送消息')}
                  accessibilityHint={canWaitToSendText && sendReady ? t('连接恢复后发送') : undefined}
                  accessibilityState={{ disabled: !sendReady, busy: sending }} disabled={!sendReady} onPress={() => { void send(); }}
                  style={({ pressed }) => [styles.send, { backgroundColor: sendReady || sending ? colors.action : colors.raised, opacity: pressed ? 0.83 : 1 }]}>
                  {sending ? <ActivityIndicator color={colors.onAction} size="small" /> : <Glyph name="arrow-up" color={sendReady ? colors.onAction : colors.disabled} size={23} />}
                </Pressable>
              </View>
            </View>
            <AttachmentTray open={trayOpen} canAddFiles={draftReady && canAddFiles && !toolsDisabled}
              canAddImages={draftReady && canAddFiles && acceptsImages && !toolsDisabled}
              pick={source => { void pick(source); }} colors={colors} />
          </View>
        </View>
      </MobileKeyboardArea>
      <ModelChooser open={chooserOpen} close={() => setMenu(undefined)} select={id => { void changeModel(id); }} colors={colors}
        options={options} selectedId={selectedModel?.id} changing={changingModel} error={modelError} />
    </View>
  );
}

const styles = StyleSheet.create({
  area: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 11, paddingVertical: 5, gap: 6 },
  hidden: { display: 'none' },
  shell: { borderRadius: composerRadius, padding: 5, gap: 3 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  input: { flex: 1, minWidth: 0, minHeight: 44, maxHeight: 134, paddingHorizontal: 8, paddingVertical: 10, fontSize: 16, lineHeight: 23, textAlignVertical: 'top' },
  send: { width: 44, height: 44, borderRadius: 16, justifyContent: 'center', alignItems: 'center' },
});
