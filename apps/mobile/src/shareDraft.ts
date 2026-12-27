import { MOBILE_ATTACHMENT_LIMITS } from '@muster/mobile-protocol';
import { attachmentIssue } from './attachments';
import { t } from './i18n';
import { MOBILE_DRAFT_TEXT_LIMIT, type MobileModel, type MobileThreadRef } from './model';
import type { IncomingShare } from './systemHandoff';

/** Called after opening the chosen workspace and restoring its draft. No send. */
export async function appendShare(model: MobileModel, ref: MobileThreadRef, share: IncomingShare) {
  const thread = model.thread;
  if (!thread || thread.ref.hostId !== ref.hostId || thread.ref.kind !== ref.kind || thread.ref.id !== ref.id ||
      thread.draftDenied || thread.attachmentDraftReady === false || thread.data?.canSend === false) {
    throw new Error(thread?.attachmentDraftError ?? t('无法加入草稿，请选择可发送消息的工作区。'));
  }
  const original = model.draftText(ref) ?? '';
  const value = [original, share.text].filter(Boolean).join('\n\n');
  if (value.length > MOBILE_DRAFT_TEXT_LIMIT) throw new Error(t('合并后超过 12,000 字，请缩短内容或选择其他工作区。'));
  if (share.files.length) {
    const composer = thread.data?.composer;
    const modelOption = composer?.models.find(option => option.id === (composer.modelId ?? 'default'));
    const files = [...model.draftAttachments?.(ref) ?? [], ...share.files];
    if (!model.rememberDraftAttachments || (thread.data && !composer?.attachments)) {
      throw new Error(t('这个工作区暂时不能添加附件，请换一个工作区。'));
    }
    const warning = attachmentIssue(files, composer?.attachments ?? MOBILE_ATTACHMENT_LIMITS, modelOption?.acceptsImages !== false);
    if (warning) throw new Error(warning);
    // The encrypted attachment store commits as a unit. Leave text as it
    // was when copying a file fails, so retrying never doubles the text.
    await model.rememberDraftAttachments(ref, files);
  }
  if (value !== original) model.rememberDraftText(ref, value);
}
