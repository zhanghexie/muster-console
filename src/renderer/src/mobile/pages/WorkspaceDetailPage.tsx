import { useRequestOwner } from '../../hooks/useRequestOwner';
import { useScopedState } from '../../hooks/useScopedState';
/**
 * 手机端 L2 工作区详情（mobile-remote-interaction-plan）：置顶调度 Agent 卡
 * （状态胶囊 + 低频消息预览，见 useDispatchDigest）+ 按下一步分组的会话列表；
 * 「＋」弹底部抽屉选模式新建 GUI 会话（sessions.create 直建空会话，首条消息在
 * L3 输入框发——与桌面左栏 createTerminal 同一条管线）。
 *
 * T5.6：pty 会话可进 L3（仅回复框 → 邮箱存信）；GUI 会话进对话+审批卡。
 */
import React, { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '../../../../shared/relativeTime';
import { sessionCliLabel, formatSessionListName } from '../../../../shared/sessionListName';
import { runtimeSurface } from '../../../../shared/types';
import { useRuntimesStore, useSessionStore, useWorkspaceStore } from '../../store';
import { MarkdownPreview } from '../../components/MarkdownBody';
import { TaskSourceField, useTaskSource } from '../../components/TaskSourceField';
import { MobileTopbar } from '../MobileTopbar';
import { MobileSheet } from '../MobileSheet';
import { useDispatchDigest } from '../useDispatchDigest';
import { capsuleKindClass, dispatchCapsule, miniCapsuleClass, listableSession, mobileItem, sessionCapsule } from '../sessionStatus';
import { boardGroupText, compareBoardItems, type BoardGroup } from '../../../../shared/boardNext';
import { isGlobalBoardSession } from '../../../../shared/boardStatus';
import { queueLabel } from '../../../../shared/boardQueueLabel';
import { useBoardClock } from '../../panels/boardClock';
import { availableRuntimeEntries, runtimeSelectionAvailable, useRuntimeAvailability } from '../../hooks/useRuntimeAvailability';

const groupOrder: BoardGroup[] = ['needsYou', 'attention', 'working', 'done', 'other', 'archived'];

export function WorkspaceDetailPage(props: {
  wsId: string;
  onBack: () => void;
  onOpenChat: (wsId: string, target: { kind: 'dispatch' } | { kind: 'session'; sessionId: string }) => void;
  onTip: (text: string) => void;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { sessions, boardQueues = [] } = useSessionStore();
  const queue = boardQueues.find(q => q.workspaceId === props.wsId);
  const now = useBoardClock();
  const { runtimes } = useRuntimesStore();
  const [createOpen, setCreateOpen] = useScopedState([props.wsId], false);
  const [creating, setCreating] = useScopedState([props.wsId], false);
  const { workspaces } = useWorkspaceStore();
  const workspace = workspaces.find(w => w.id === props.wsId);
  const source = useTaskSource(createOpen, workspace);
  const availability = useRuntimeAvailability(createOpen);
  const registeredRef = useRef(runtimes);
  registeredRef.current = runtimes;
  const createRequest = useRequestOwner(props.wsId);

  const digest = useDispatchDigest(props.wsId);
  const dispatch = dispatchCapsule(digest.board);

  const groups = useMemo(() => {
    type Row = { s: (typeof sessions)[number]; item: ReturnType<typeof mobileItem> };
    const groups = new Map<BoardGroup, Row[]>();
    for (const s of sessions) {
      if ((s.workspaceId ?? '') !== props.wsId) continue;
      // Show archived receipts without selecting or reopening a closed session.
      if (!listableSession(s) && !(s.archived && isGlobalBoardSession(s))) continue;
      const item = mobileItem(s, now);
      if (s.archived && item.group !== 'done' && item.group !== 'attention') continue;
      const group = groups.get(item.group);
      if (group) group.push({ s, item });
      else groups.set(item.group, [{ s, item }]);
    }
    for (const [group, rows] of groups) rows.sort((a, b) =>
      (group === 'needsYou' ? 0 : Number(!!b.s.pinned) - Number(!!a.s.pinned)) ||
      compareBoardItems(a.item, b.item) || a.s.id.localeCompare(b.s.id));
    return groups;
  }, [sessions, props.wsId, now]);

  const chatRuntimes = useMemo(
    () => availableRuntimeEntries(availability.snapshot, runtimes).filter(r => runtimeSurface(r) === 'chat'),
    [availability.snapshot, runtimes]
  );

  const isChatSession = (s: (typeof sessions)[number]): boolean => {
    const entry = s.runtime ? runtimes.find((r) => r.id === s.runtime) : undefined;
    return runtimeSurface(entry) === 'chat';
  };

  const onRowTap = (s: (typeof sessions)[number]): void => {
    props.onOpenChat(props.wsId, { kind: 'session', sessionId: s.id });
  };

  const onCreate = async (runtime: string): Promise<void> => {
    if (creating || !availability.ready || !source.target) return;
    const attempt = createRequest.begin();
    setCreating(true);
    try {
      const checked = await availability.refresh(true) ?? availability.snapshot;
      if (!createRequest.isCurrent(attempt)) return;
      const piModeId = runtime === 'acp' ? checked?.acpAgents[0]?.id : undefined;
      if (!runtimeSelectionAvailable(checked, registeredRef.current, runtime, piModeId)) throw new Error(t('所选 Worker 已不可用，请重新选择'));
      const meta = await window.api.sessions.create({ runtime, ...source.target, ...(piModeId ? { piModeId } : {}) });
      if (!createRequest.isCurrent(attempt)) return;
      setCreateOpen(false);
      props.onOpenChat(props.wsId, { kind: 'session', sessionId: meta.id });
    } catch (e) {
      if (createRequest.isCurrent(attempt)) props.onTip((e as Error).message || t('创建失败'));
    } finally {
      if (createRequest.isCurrent(attempt)) setCreating(false);
    }
  };

  return (
    <div className="ma-page-body ma-ws-detail">
      <MobileTopbar title={workspace?.name ?? t('工作区')} onBack={props.onBack}>
        {props.children}
        <button type="button" className="ma-topbar-btn ma-create-session" aria-label={t('新建会话')}
          disabled={creating || !workspace} onClick={() => setCreateOpen(true)}>
          ＋
        </button>
      </MobileTopbar>
      <main className="ma-scroll">
        <button
          type="button"
          className={`ma-dispatch-card${dispatch.kind === 'active' ? ' busy' : ''}`}
          onClick={() => props.onOpenChat(props.wsId, { kind: 'dispatch' })}
        >
          <span className="ma-dispatch-icon" aria-hidden>
            ✦
          </span>
          <span className="ma-ws-info">
            <span className="ma-ws-name">{t('调度 Agent')}</span>
            <span className="ma-ws-sub">
              {digest.board.desktopOnly ? t('请在电脑端处理') : digest.preview ? <MarkdownPreview text={digest.preview} /> :
                (dispatch.kind === 'active' ? t('正在处理…') : t('工作区管家：对话 / 状态 / 远程审批'))}
            </span>
          </span>
          <span className={`ma-mini-capsule ${miniCapsuleClass(dispatch)}`}>
            {dispatch.label}
          </span>
        </button>

        {groups.size === 0 && !queue && <div className="ma-empty">{t('暂无会话，点右上角「＋」新建')}</div>}
        {groupOrder.map(group => {
          const items = groups.get(group) ?? [];
          const pending = group === 'working' && queue;
          if (!items.length && !pending) return null;
          return <React.Fragment key={group}>
            <div className="ma-section-title">{t(boardGroupText[group])}</div>
            {pending && <div className="board-queue-line">{queueLabel(pending)}</div>}
            {items.map(({ s, item }) => {
              const cap = sessionCapsule(s, item);
              const desktop = item.desktopOnly || group === 'needsYou' && !['question', 'approval'].includes(item.state);
              const detail = [
                desktop && t('请在电脑端处理'),
                item.total && t('{{merged}}/{{total}} 个仓库已完成合入', { merged: item.merged ?? 0, total: item.total }),
                item.failed && t('{{n}} 项必需检查未通过', { n: item.failed }),
                item.missing && t('{{n}} 项必需检查缺少依据', { n: item.missing }),
                (item.pending ?? 0) > 1 && t('另有 {{n}} 项', { n: (item.pending ?? 1) - 1 }),
                s.archived && t('已归档'), formatRelativeTime(item.since)
              ].filter(Boolean).join(' · ');
              const content = <>
                <span className="ma-ws-info">
                  <span className="ma-ws-name"><MarkdownPreview text={formatSessionListName(s.name, sessionCliLabel(s, runtimes))} /></span>
                  <span className="ma-ws-sub">{detail}</span>
                </span>
                <span className={capsuleKindClass(cap.kind) + (cap.exited ? ' dim' : '')}>
                  <span className="session-capsule-label">{cap.label}</span>
                </span>
              </>;
              if (s.archived) return <div key={s.id} className="ma-session-row receipt">{content}</div>;
              return <button key={s.id} type="button" onClick={() => onRowTap(s)}
                className={`ma-session-row${group === 'needsYou' ? ' needs' : ''}${isChatSession(s) ? '' : ' is-cli'}`}>
                {content}
              </button>;
            })}
          </React.Fragment>;
        })}
      </main>

      <MobileSheet open={createOpen} onClose={() => { if (!creating) setCreateOpen(false); }} title={t('新建会话')}>
        <TaskSourceField source={source} disabled={creating} />
        {!availability.snapshot || availability.error || chatRuntimes.length === 0 ? <div className="ma-sheet-note" role="status">
          {availability.loading ? t('正在检测 Worker…') : availability.error ? t('Worker 检测失败：{{message}}', { message: availability.error }) : t('暂无可用 Worker，请在设置中安装或配置')}
          {!availability.loading ? <button type="button" disabled={creating} onClick={() => void availability.refresh(true)}>{t('重新检测 Worker')}</button> : null}
        </div> : null}
        {chatRuntimes.map((r) => (
            <button
              type="button"
              key={r.id}
              className="ma-sheet-item" aria-busy={availability.loading}
              disabled={creating || !availability.ready || !source.target}
              onClick={() => void onCreate(r.id)}
            >
              {r.label}
            </button>
          ))}
      </MobileSheet>
    </div>
  );
}
