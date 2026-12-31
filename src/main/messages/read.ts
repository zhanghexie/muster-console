import { normalizeMailboxOffsets } from '../../shared/sessionToolArgs';
import type { AppContext } from '../context';
import { currentExecution, currentPrincipal, schedulerOrigin } from '../agent/agentScope';
import { currentDeliveryTurn, deliveryDigest } from '../agent/orchestrator/deliveryOrigin';
import { versionedDelivery } from '../../shared/workerDelivery';
import { isBoundDeliveryReader } from '../tasks/deliveryRequirements';
import { currentToolInvocation } from '../runtimeKernel/toolInvocation';
import { clipObservationText } from '../../shared/sessionObservation';
import { mailboxEntries, readAgentMessageEntry, readAgentMessageBody, markAgentMessagesReadInStore, persistAgentMessageSourceAgentInStore } from '../metaAgent/messageStore';
import { canonicalMailboxId, mailboxStores } from './deliver';
import { receiveMailbox } from './receive';
import { mailDeliveryBinding, mailboxSender, type ReadMailboxArgs } from './mailbox';
import { isHostNotification } from '../../shared/hostNotification';
import { initialAssignmentStatus, isAgentMessageId, publicMailWakeReceipt } from '../../shared/agentMessage';
import type { MailBodyRef } from '../../shared/mailActivity';

/** Resolve a displayed letter by its exact storage and sender identity. Never writes receipts. */
export function readMailBodyForDisplay(ref: MailBodyRef): string | null {
  const { mailboxWorkspaceId, messageId, from } = ref ?? {};
  if (typeof mailboxWorkspaceId !== 'string' || !mailboxWorkspaceId.trim() || mailboxWorkspaceId.length > 512 ||
      typeof from !== 'string' || !from || from.length > 512 ||
      typeof messageId !== 'string' || messageId.length > 64 || !isAgentMessageId(messageId)) return null;
  const entry = readAgentMessageEntry(mailboxWorkspaceId, messageId);
  if (!entry || canonicalMailboxId(entry.from, mailboxWorkspaceId) !== canonicalMailboxId(from, mailboxWorkspaceId) ||
      isHostNotification(entry)) return null;
  return readAgentMessageBody('', mailboxWorkspaceId, entry);
}

export { mailboxSender, type ReadMailboxArgs } from './mailbox';

/** Lists never mark read. Opening a body marks read only for its actual recipient AI. */
export async function readMailbox(ctx: AppContext, args: ReadMailboxArgs,
  actor: { id: string; hostView: boolean; workspaceId: string }, signal?: AbortSignal) {
  if ('waitMs' in args) throw new Error('waitMs is removed: waiting moved to host.waitFor({condition, note, priority?}).');
  if ('watchSessionIds' in args) throw new Error('watchSessionIds is removed: waiting moved to host.waitFor({condition, note, priority?}).');
  args = normalizeMailboxOffsets(args);
  if (signal?.aborted) throw new Error('收信已取消');
  const principal = currentPrincipal();
  const scheduler = actor.hostView && principal.kind === 'scheduler';
  const id = scheduler ? `orchestrator:${actor.workspaceId}` : actor.id;
  const hostView = actor.hostView && !scheduler;
  const workspace = principal.workspaceId ?? actor.workspaceId;
  const origin = scheduler ? schedulerOrigin(workspace) : undefined;
  const turn = actor.hostView ? currentDeliveryTurn(workspace) : undefined;
  const call = actor.hostView ? currentToolInvocation() : undefined;
  const remote = origin?.remote || call?.remote;
  const deliveryScope = remote ? origin?.remoteScope : undefined;
  const worker = !actor.hostView ? ctx.sessions?.peek?.(id) : undefined;
  const delegation = versionedDelivery(worker);
  const authorize = () => {
    currentExecution();
    if (signal?.aborted) throw new Error('收信已取消');
    // A different /bind chat with the same Worker must not gain the original conversation's mailbox.
    if (worker && delegation?.origin.remote && (!isBoundDeliveryReader(ctx, worker) ||
        ctx.sessions.peek(id) !== worker || versionedDelivery(worker)?.origin.inputId !== delegation.origin.inputId))
      throw new Error('远程收信授权已失效，请重新绑定后重试。');
    if (remote && (!scheduler || !deliveryScope || !/^[a-f0-9]{64}$/.test(deliveryScope) || workspace !== actor.workspaceId ||
        turn && currentDeliveryTurn(workspace) !== turn ||
        call && (call.sessionId !== id || call.remoteScope !== deliveryScope) ||
        !ctx.isRemoteDeliveryAuthorized?.(deliveryScope))) {
      throw new Error('远程收信授权已失效，请重新绑定后重试。');
    }
  };
  authorize();
  const cursorOwner = remote ? deliveryDigest(['remote-mail-v1', id, deliveryScope,
    origin?.schedulerSessionId]) : delegation?.origin.remote ?
    deliveryDigest(['remote-worker-mail-v1', id, delegation.origin.remoteScope, delegation.origin.inputId]) : undefined;
  const snapshot = (positions?: Record<string, number>) => mailboxStores(ctx, hostView ? actor.workspaceId : args.mailboxWorkspaceId)
    .filter(w => (!args.mailboxWorkspaceId || w.workspaceId === args.mailboxWorkspaceId) &&
      // hostView 的可见面本就只有自身工作区（下方终过滤），无需读取其余工作区账本（F-04 扫描域收敛）
      (!hostView || w.workspaceId === actor.workspaceId))
    .flatMap(w => {
      if (args.messageId) {
        const message = readAgentMessageEntry(w.workspaceId, args.messageId);
        return message && (!remote || message.meta?.deliveryScope === deliveryScope) ? [{ ...w, message }] : [];
      }
      const entries = mailboxEntries(w.workspaceId, {
        ...(hostView ? {} : args.box === 'sent' ? { sender: id } : { recipient: id }),
        ...(remote ? { deliveryScope } : { unread: !positions && args.unreadOnly, after: positions?.[w.workspaceId] })
      });
      // Cursor positions are visible to the caller. Use only the authorized mailbox's
      // sequence, including earlier read letters so that body replay remains stable.
      const visible = remote ? entries.filter(m => m.meta?.deliveryScope === deliveryScope && !isHostNotification(m))
        .map((message, index) => ({ ...message, sequence: index + 1 }))
        .filter(m => !m.read || m.sequence > (positions?.[w.workspaceId] ?? 0)) : entries;
      return visible.map(message => ({ ...w, message }));
    })
    .filter(({ message }) => !isHostNotification(message))
    .filter(({ workspaceId, message: m }) => hostView ? workspaceId === actor.workspaceId
      : m.from === id || canonicalMailboxId(m.to, workspaceId) === id);
  if (args.messageId) {
    if (args.cursor) throw new Error('单封正文读取不与游标混用');
    const entries = snapshot();
    const found = entries.filter(e => e.message.id === args.messageId);
    if (found.length > 1) throw new Error('旧消息 ID 跨工作区重名，请指定 mailboxWorkspaceId');
    if (!found.length) throw new Error('信件不存在或不属于当前邮箱');
    const { root, workspaceId, message } = found[0]!;
    const body = readAgentMessageBody(root, workspaceId, message);
    const offset = Number.isFinite(args.offset) ? Math.min(body.length, Math.max(0, Math.floor(args.offset!))) : 0;
    const length = Number.isFinite(args.length) ? Math.max(1, Math.min(5000, Math.floor(args.length!))) : 4000;
    if (offset >= body.length && body.length) throw new Error('bodyOffset 超出正文范围');
    const page = clipObservationText(body.slice(offset), length);
    if (page.truncated && /[\uD800-\uDBFF]$/.test(page.text)) page.text = page.text.slice(0, -1);
    if (!page.text && body.length) throw new Error('length 不足以读取一个完整字符');
    if (!hostView && canonicalMailboxId(message.to, workspaceId) === id && !message.read) {
      authorize();
      await markAgentMessagesReadInStore(root, workspaceId, [message.id], signal);
      authorize();
      const updated = readAgentMessageEntry(workspaceId, message.id)!;
      message.read = updated.read; message.readAt = updated.readAt;
      ctx.sessions.broadcastMessagesChanged();
    }
    // F-05：无快照旧信按当前会话状态回填身份后一次性固化落盘，后续读取不再随
    // 发送者改名/删除漂移；固化失败回落现行为（下次读取重试），不影响本次读取。
    const backfill = message.sourceAgent ?? mailboxSender(ctx, message.from, message.fromName);
    if (!message.sourceAgent && backfill) {
      try { await persistAgentMessageSourceAgentInStore(root, workspaceId, message.id, backfill); }
      catch (error) { console.warn('[read] sourceAgent 回填固化失败，回落按读取时现状', error); }
    }
    authorize();
    const { meta, sequence, initialAssignmentReceipt: _assignment, wakePaused: _paused, wakeDeferred: _deferred, wakeAtIdle: _atIdle,
      wakeError: _error, wakeUncertain: _uncertain, notifiedAt: _notified, deliveryMethod: _delivery, ...publicMessage } = message;
    const { deliveryScope: _scope, ...publicMeta } = meta ?? {};
    return { ...publicMessage, ...mailDeliveryBinding(ctx, workspaceId, message), ...(!remote && sequence !== undefined ? { sequence } : {}),
      ...(Object.keys(publicMeta).length ? { meta: publicMeta } : {}),
      ...publicMailWakeReceipt(message), initialAssignment: initialAssignmentStatus(message),
      sourceAgent: backfill, mailboxWorkspaceId: workspaceId, text: page.text,
      totalChars: body.length, offset, nextOffset: offset + page.text.length < body.length ? offset + page.text.length : null,
      truncated: offset > 0 || page.truncated, read: message.read, readAt: message.readAt ?? null };
  }
  const box = args.box ?? 'inbox';
  if (box !== 'inbox' && box !== 'sent') throw new Error('box 必须为 inbox 或 sent');
  args = { ...args, includeBody: args.includeBody ?? box === 'inbox', unreadOnly: args.unreadOnly ?? box === 'inbox' };
  if ((args.includeBody !== false && box === 'inbox') || args.includeBody || args.cursor !== undefined) {
    return receiveMailbox(ctx, args, { id: hostView ? `host:${actor.workspaceId}` : id, hostView,
      workspaceId: actor.workspaceId, cursorOwner, authorize }, snapshot, signal);
  }
  const entries = snapshot();
  const rows = entries.filter(({ workspaceId, message: m }) => hostView || (box === 'sent' ? m.from === id : canonicalMailboxId(m.to, workspaceId) === id))
    .filter(({ message: m }) => (!args.unreadOnly || !m.read) && (args.since === undefined || m.ts > args.since))
    .sort((a, b) => b.message.ts - a.message.ts || b.message.id.localeCompare(a.message.id));
  const offset = Number.isFinite(args.offset) ? Math.max(0, Math.floor(args.offset!)) : 0;
  const limit = Number.isFinite(args.limit) ? Math.max(1, Math.min(50, Math.floor(args.limit!))) : 12;
  const messages: object[] = [];
  let size = 0;
  for (const { workspaceId, message: m } of rows.slice(offset, offset + limit)) {
    const row = { id: m.id, from: m.from, fromName: m.fromName, to: m.to, toName: m.toName,
      subject: m.subject, kind: m.kind, replyTo: m.replyTo, askId: m.meta?.askId,
      preview: clipObservationText(m.text, 160).text, ts: m.ts, receipt: m.receipt, read: m.read,
      readAt: m.readAt ?? null, ...(!m.read ? { notifiedAt: m.notifiedAt ?? null } : {}),
      ...publicMailWakeReceipt(m), ...mailDeliveryBinding(ctx, workspaceId, m),
      initialAssignment: initialAssignmentStatus(m),
      ...(m.interruption ? { interruption: m.interruption } : {}),
      totalChars: m.bodyChars ?? m.text.length, mailboxWorkspaceId: workspaceId };
    const chars = JSON.stringify(row).length;
    if (messages.length && size + chars > 6000) break;
    messages.push(row); size += chars;
  }
  return { mailbox: id, box, total: rows.length, unread: rows.filter(e => !e.message.read).length, messages,
    nextOffset: offset + messages.length < rows.length ? offset + messages.length : null,
    note: '列表不标已读。用 messageId 打开正文；已读只表示收件 AI 主动打开，不代表处理完成。' };
}
