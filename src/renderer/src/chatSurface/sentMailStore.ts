import { mailActivityKey, type MailActivity } from '../../../shared/mailActivity';
import type { ChatMessage } from '../../../shared/types';
import { t } from '../../../shared/i18n';
import { showTip } from '../tips';

const STORAGE_KEY = 'muster.sent-mail-previews.v1';
const MAX_PREVIEWS = 100;
const listeners = new Set<() => void>();
let previews: readonly MailActivity[] | undefined;
let saveFailed = false;
const EMPTY_PREVIEWS: readonly MailActivity[] = [];

function isSentPreview(value: unknown): value is MailActivity {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<MailActivity>;
  return typeof row.from === 'string' && !!row.from && !['host', 'human', 'scheduler'].includes(row.from) &&
    !row.from.startsWith('orchestrator:') && typeof row.to === 'string' && row.from !== row.to &&
    typeof row.id === 'string' && typeof row.mailboxWorkspaceId === 'string' &&
    typeof row.fromName === 'string' && typeof row.toName === 'string' &&
    (row.subject === undefined || typeof row.subject === 'string') &&
    typeof row.ts === 'number' && Number.isFinite(new Date(row.ts).getTime()) &&
    typeof row.text === 'string' && typeof row.totalChars === 'number' && row.totalChars >= row.text.length;
}

export function getSentMailPreviews(): readonly MailActivity[] {
  if (previews) return previews;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    previews = Array.isArray(saved) ? saved.filter(isSentPreview).slice(-MAX_PREVIEWS) : [];
  } catch (error) {
    console.warn('[sent-mail] could not restore previews', error);
    previews = [];
  }
  return previews;
}

export function subscribeSentMailPreviews(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const noSentMailPreviews = () => EMPTY_PREVIEWS;
export const subscribeNoSentMail = () => () => {};

/** Older and out-of-turn previews have a timestamp but no part anchor. */
export function placeSentMailPreviews(previews: readonly MailActivity[], sessionId: string,
  messages: readonly ChatMessage[], hasEarlier: boolean) {
  const before: MailActivity[] = [];
  const after = new Map<string, MailActivity[]>();
  const letters = previews.filter(letter => letter.from === sessionId).sort((a, b) => a.ts - b.ts);
  if (!letters.length) return { before, after };
  const attached = new Set(messages.flatMap(message => (message.displayItems ?? []).flatMap(item =>
    item.kind === 'sent-mail' ? [mailActivityKey(item.letter)] : [])));
  const newestFirst = messages.filter(message => !message.queued).reverse();
  for (const letter of letters) {
    if (attached.has(mailActivityKey(letter))) continue;
    const preceding = newestFirst.find(message => message.createdAt <= letter.ts);
    if (!preceding) {
      if (!hasEarlier) before.push(letter);
      continue;
    }
    const group = after.get(preceding.id);
    if (group) group.push(letter);
    else after.set(preceding.id, [letter]);
  }
  return { before, after };
}

/**
 * 会话删除后的节选清理：节选按发件会话归属（from）。删掉的 Worker/专家不该在
 * 本机缓存里继续留最多 100 条 UI 已不可达的信。只在实际删到东西时重写并通知。
 */
export function pruneSentMailPreviews(senderIds: Iterable<string>): void {
  const doomed = new Set(senderIds);
  if (!doomed.size) return;
  const current = getSentMailPreviews();
  const kept = current.filter(letter => !doomed.has(letter.from));
  if (kept.length === current.length) return;
  previews = kept;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(kept));
    saveFailed = false;
  } catch (error) {
    /* 清理写失败不打断删除流程，也不弹「保存失败」（那是丢数据提示）：最坏只是盘上多留几条 UI 已不可达的节选 */
    console.warn('[sent-mail] could not prune previews', error);
  }
  listeners.forEach(listener => listener());
}

/** The activity event is emitted after the ledger commits. Departure is a pending write. */
export function recordSentMailPreview(letter: MailActivity): void {
  if (letter.inTranscript || !isSentPreview(letter)) return;
  const current = getSentMailPreviews();
  const key = mailActivityKey(letter);
  if (current.some(row => mailActivityKey(row) === key)) return;
  previews = [...current, letter].slice(-MAX_PREVIEWS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(previews));
    saveFailed = false;
  } catch (error) {
    if (!saveFailed) {
      console.warn('[sent-mail] could not save previews', error);
      showTip(t('已发送邮件的节选无法保存到本机，重开后可能丢失。'), { tone: 'error' });
    }
    saveFailed = true;
  }
  listeners.forEach(listener => listener());
}
