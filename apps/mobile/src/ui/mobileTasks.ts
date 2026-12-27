import { useMemo, useSyncExternalStore } from 'react';
import { compareBoardItems, mobileBoardItem, type MobileConversation } from '@muster/mobile-protocol';
import type { MobileDevice, MobileModel, MobileThreadRef } from '../model';
import { t } from '../i18n';

export type OwnedConversation = { device: MobileDevice; conversation: MobileConversation };

export function openTarget({ device, conversation }: OwnedConversation): MobileThreadRef {
  return { hostId: device.id, ...conversation.target };
}

export function recentKey(ref: MobileThreadRef): string {
  return JSON.stringify([ref.hostId, ref.kind, ref.id]);
}

export function rowKey(item: OwnedConversation): string { return recentKey(openTarget(item)); }

export function draftLabel(model: MobileModel, ref: MobileThreadRef) {
  const draft = model.draftStatus?.(ref);
  const text = draft?.text ?? !!model.draftText(ref)?.trim();
  const files = draft?.attachments ?? !!model.draftAttachments?.(ref)?.length;
  return files ? text ? t('草稿 · 含附件') : t('附件草稿') : text ? t('草稿') : undefined;
}

export function pendingOnPhone(item: OwnedConversation, now: number) {
  const { device, conversation } = item;
  const board = mobileBoardItem(conversation);
  return device.state === 'online' && !conversation.archived && board.group === 'needsYou' && !board.desktopOnly &&
    (board.deadlineAt === undefined || board.deadlineAt > now) &&
    (board.state === 'question' || board.state === 'approval' || board.state === 'action');
}

export function compareTasks(a: OwnedConversation, b: OwnedConversation, now: number) {
  return Number(pendingOnPhone(b, now)) - Number(pendingOnPhone(a, now)) ||
    compareBoardItems(mobileBoardItem(a.conversation), mobileBoardItem(b.conversation)) || rowKey(a).localeCompare(rowKey(b));
}

export function pendingCount(rows: readonly OwnedConversation[]) {
  return rows.reduce((sum, { conversation }) => sum + Math.max(1, mobileBoardItem(conversation).pending ?? 1), 0);
}

export function pendingTasks(devices: readonly MobileDevice[], now: number) {
  const rows = devices.flatMap(device => device.state === 'revoked' ? [] :
    [...device.agents, ...device.conversations].flatMap(conversation => {
      const board = mobileBoardItem(conversation);
      return conversation.archived || board.archived || board.group !== 'needsYou' || (board.deadlineAt !== undefined && board.deadlineAt <= now)
        ? [] : [{ conversation, device }];
    })).sort((a, b) => compareTasks(a, b, now));
  const actionable = rows.filter(item => pendingOnPhone(item, now));
  return { now, count: pendingCount(rows), phoneCount: pendingCount(actionable), actionable };
}

// Only wake the home screen when a request expires. Individual visible
// countdowns can update more often without invalidating all three pages.
export function usePendingTasks(devices: readonly MobileDevice[]) {
  const deadlines = useMemo(() => devices.flatMap(device => [...device.agents, ...device.conversations]
    .flatMap(item => item.board?.group === 'needsYou' && item.board.deadlineAt ? [item.board.deadlineAt] : [])).sort((a, b) => a - b), [devices]);
  const nextDeadline = () => deadlines.find(value => value > Date.now());
  const next = useSyncExternalStore(notify => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const deadline = nextDeadline();
      if (deadline !== undefined) timer = setTimeout(() => { notify(); schedule(); }, Math.min(2_147_483_647, Math.max(1, deadline - Date.now() + 1)));
    };
    schedule();
    return () => clearTimeout(timer);
  }, nextDeadline);
  return useMemo(() => pendingTasks(devices, Date.now()), [devices, next]);
}

export function requestKey(item: OwnedConversation) {
  const board = mobileBoardItem(item.conversation);
  return JSON.stringify([rowKey(item), item.device.mediaVersion, board.since, board.state, board.deadlineAt]);
}
