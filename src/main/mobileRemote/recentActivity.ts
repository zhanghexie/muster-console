import path from 'node:path';
import { attachmentDisplay } from '../../shared/attachmentDisplay';
import { boardReplyLine, boardReplyPartsLine } from '../../shared/boardReplyPreview';
import { omitGuiHostContextPrefix } from '../../shared/guiHostContext';
import { guiMessageText, type GuiChatMessage, type GuiMessagePart } from '../../shared/guiWorker';
import { t } from '../../shared/i18n';
import type { SessionMeta } from '../../shared/types';

export function mobilePreviewText(text: string): string {
  const imageLabel = t('图片');
  return text
    .replace(/!\[([^\]\r\n]{0,160})\]\(<?data:image\/[\w.+-]+;base64,[a-z0-9+/]+={0,2}>?\)/giu, (_, alt: string) => alt.trim() || imageLabel)
    .replace(/data:image\/[\w.+-]+;base64,[a-z0-9+/]+={0,2}/giu, imageLabel);
}

function workerTextLine(parts: readonly GuiMessagePart[]): string {
  return boardReplyPartsLine(parts.flatMap(part => part.kind === 'text' ? [mobilePreviewText(part.text)] : []));
}

function workerPreview(message: GuiChatMessage, generatedImages: boolean): string {
  if (message.userQuestion) {
    const { anchorPartIndex, status } = message.userQuestion;
    if (!message.host && status !== 'pending' && anchorPartIndex !== undefined && Number.isInteger(anchorPartIndex)) {
      const continuation = workerTextLine(message.parts.slice(Math.max(0, anchorPartIndex)));
      if (continuation) return continuation;
    }
    const label = message.userQuestion.approval ? t('审批') : t('提问');
    if (message.userQuestion.localOnly) return label;
    const question = mobilePreviewText(message.userQuestion.questions[0]?.question ?? '').trim();
    return question ? `${label} · ${question}`.slice(0, 240) : label;
  }
  if (message.approval) {
    const label = t('审批');
    const tool = message.approval.toolName.trim();
    return tool ? `${label} · ${tool}`.slice(0, 240) : label;
  }
  if (message.host) return '';

  if (message.role === 'user') {
    const body = guiMessageText(message);
    const visible = message.workerTask ? omitGuiHostContextPrefix(body) : body;
    const { text, attachments } = attachmentDisplay(visible);
    const line = boardReplyLine(mobilePreviewText(text));
    if (line) return line;
    if (attachments.length) return attachments[0]!.name.slice(0, 240);
  } else {
    const line = workerTextLine(message.parts);
    if (line) return line;
  }

  const hasGeneratedImage = generatedImages && message.parts.some(part => {
    if (part.kind !== 'tool' || !/^image[_\s.-]?generation$/i.test(part.tool.name)) return false;
    const saved = part.tool.input?.savedPath;
    return typeof saved === 'string' && path.isAbsolute(saved);
  });
  return message.images?.length || hasGeneratedImage ? t('图片') : '';
}

/** Compute once when the GUI host already owns the history. Snapshots only read the saved summary. */
export function workerRecentActivity(messages: readonly GuiChatMessage[], runtime?: string): Exclude<SessionMeta['mobileActivity'], undefined> {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    const preview = workerPreview(message, runtime === 'codex-gui');
    if (preview) return { updatedAt: message.ts, preview };
  }
  return null;
}
