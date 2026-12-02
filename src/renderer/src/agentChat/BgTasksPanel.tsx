import { useClock } from '../hooks/useClock';
/**
 * 后台任务面板：在输入壳上方留边的浮层（portal 进 .chat-input-shell 渲染，
 * mp-pop mp-pop-up + usePresence；见 BgTasksArea 头注释）。
 * 左侧任务列表与清理操作，右侧查看选中的任务。
 * 三种详情：
 * - 子代理 = AgentTranscript（与主聊天同构，无输入条）；
 * - 后台终端 = TerminalView 直连 bg-* PTY（实时输出 + 可打字介入）；
 * - 定时器 = 倒计时卡。
 */
import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BgTaskRecord } from '../../../shared/backgroundTasks';
import type { GuiChatMessage } from '../../../shared/guiWorker';
import { t } from '../../../shared/i18n';
import { TerminalView } from '../components/TerminalView';
import { IconTrash } from '../components/icons';
import { ChatTranscript } from '../chatSurface/ChatTranscript';
import { guiTranscriptBinding } from '../chatSurface/guiMessageView';
import { useRuntimesStore, useSessionStore, useWorkspaceStore } from '../store';
import type { ChatAvatarContext } from '../../../shared/userAvatar';
import type { TerminalOutputState } from '../terminal/useTerminalSession';
import { bgTaskStateText } from './bgTaskStateText';

// ---------- 面板尺寸（右上角拖拽调整；localStorage 记忆，跨开合/重启） ----------
const BG_SIZE_KEY = 'bg-tasks-pop-size';
const BG_SIZE_MIN = { w: 380, h: 260 };

function loadSavedSize(): { w: number; h: number } | null {
  try {
    const raw = localStorage.getItem(BG_SIZE_KEY);
    const v = raw ? (JSON.parse(raw) as { w: number; h: number }) : null;
    return v && v.w >= BG_SIZE_MIN.w && v.h >= BG_SIZE_MIN.h ? v : null;
  } catch {
    return null;
  }
}

let savedSize = loadSavedSize();
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

function durationLabel(t: BgTaskRecord): string {
  const end = t.endedAt ?? Date.now();
  const sec = Math.max(0, Math.round((end - t.createdAt) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  return `${min}m${sec % 60 ? `${sec % 60}s` : ''}`;
}

/** 任务用时；已结束时追加结束时刻。 */
function metaLabel(task: BgTaskRecord): string {
  const dur = durationLabel(task);
  if (task.status === 'running' || !task.endedAt) return dur;
  const d = new Date(task.endedAt);
  return `${dur} · ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

interface TaskItemProps {
  task: BgTaskRecord;
  active: boolean;
  onSelect: () => void;
  /** 删除已完成记录（running 行不显示删除） */
  onRemove?: () => void;
}

function TaskListItem(props: TaskItemProps): React.JSX.Element {
  const { task, active, onSelect, onRemove } = props;
  const { t } = useTranslation();
  const status = bgTaskStateText(task);
  const time = metaLabel(task);
  const unread = task.unread ? t('有未读结果') : undefined;
  return (
    <div className={`bg-task-item${active ? ' is-active' : ''}`}>
      <button type="button" className="bg-task-select" aria-pressed={active} onClick={onSelect}
        aria-description={[status, time, unread].filter(Boolean).join(' · ')}
        title={[task.label, task.detail, status, time, unread, task.summary].filter(Boolean).join('\n')}>
        <span className={`bg-task-item-state is-${task.status}`} aria-hidden="true" />
        <span className="bg-task-item-label">{task.label}</span>
      </button>
      {task.status !== 'running' && onRemove ? (
        <button
          type="button"
          className="bg-task-item-del"
          title={t('删除任务')}
          aria-label={t('删除任务')}
          onClick={onRemove}
        >
          <IconTrash size={11} />
        </button>
      ) : null}
    </div>
  );
}

/** 子代理详情：与主聊天同构的消息流（无输入条） */
function SubagentDetail(props: {
  taskId: string;
  parentSessionId: string;
  messages: GuiChatMessage[];
  status: BgTaskRecord['status'];
  cwd?: string;
  workspaceId?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { workspaces } = useWorkspaceStore();
  const { sessions } = useSessionStore();
  const { runtimes } = useRuntimesStore();
  const avatarContext = useMemo<ChatAvatarContext>(() => {
    const ws = props.workspaceId
      ? workspaces.find((w) => w.id === props.workspaceId)
      : undefined;
    const session = sessions.find((s) => s.id === props.parentSessionId);
    const rt = session?.runtime
      ? runtimes.find((r) => r.id === session.runtime)
      : undefined;
    return {
      surfaceKind: 'gui-session',
      workspaceAvatar: ws?.avatar,
      workspaceName: ws?.name,
      runtimeId: session?.runtime,
      runtimeLabel: rt?.label,
      sessionName: session?.name
    };
  }, [props.workspaceId, props.parentSessionId, workspaces, sessions, runtimes]);
  // ChatTranscript 合同要求 model 引用稳定（rendered memo 依赖它），勿在渲染期重建
  const binding = useMemo(() => guiTranscriptBinding(props.parentSessionId), [props.parentSessionId]);
  return (
    <ChatTranscript<GuiChatMessage>
      className="bg-task-transcript"
      model={binding}
      messages={props.messages}
      busy={props.status === 'running'}
      sessionId={props.parentSessionId}
      historyId={`bg-task:${props.taskId}`}
      cwd={props.cwd}
      workspaceId={props.workspaceId}
      avatarContext={avatarContext}
      header={
        props.messages.length === 0 ? (
          <div className="empty-hint bg-task-empty">{t('子代理已启动，正在后台执行任务…')}</div>
        ) : null
      }
    />
  );
}

function ShellDetail({ task, sessionId, workspaceId, open }: {
  task: BgTaskRecord;
  sessionId: string;
  workspaceId?: string;
  open: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [output, setOutput] = useState<TerminalOutputState>('loading');

  const outputHint = output === 'loading' ? t('正在读取终端输出…')
    : output === 'unavailable' ? t('无法读取终端输出')
    : task.status === 'running' ? t('等待终端输出…')
    : t('没有可回放的终端输出');
  const summary = output !== 'loading' && task.status !== 'running' ? task.summary : undefined;

  return (
    <section className="bg-task-terminal" aria-label={t('终端输出')}>
      <TerminalView
        sessionId={`bg-${task.id}`}
        workspaceId={task.workspaceId ?? workspaceId}
        linkSessionId={sessionId}
        visible={open}
        cwd={task.cwd}
        onOutputStateChange={setOutput}
        header={
          <pre className="bg-task-command" tabIndex={0} aria-label={t('执行命令')}>
            <span className="bg-task-command-prompt">{task.cwd ? `${task.cwd}> ` : '$ '}</span>
            <code>{task.detail}</code>
          </pre>
        }
        emptyHint={output !== 'ready' ? (
          <div className="bg-task-output-hint">
            <div role="status">{outputHint}</div>
            {summary ? <pre>{summary}</pre> : null}
          </div>
        ) : null}
      />
    </section>
  );
}

/** 定时器详情：倒计时卡 */
function TimerDetail(props: { task: BgTaskRecord; onCancel: () => void }): React.JSX.Element {
  const { task } = props;
  const { t } = useTranslation();
  const now = useClock(task.status === 'running' && task.wakeAt ? 1000 : null);
  const left = task.wakeAt ? Math.max(0, task.wakeAt - now) : 0;
  const min = Math.floor(left / 60000);
  const sec = Math.floor((left % 60000) / 1000);
  return (
    <div className="bg-timer">
      <div className="bg-timer-count" aria-hidden>
        {task.status === 'running' ? `${min}:${String(sec).padStart(2, '0')}` : '—'}
      </div>
      <div className="bg-timer-reason">{task.detail}</div>
      {task.status === 'running' ? (
        <button type="button" className="bg-btn" onClick={props.onCancel}>
          {t('取消定时')}
        </button>
      ) : (
        <div className="bg-task-result">{task.summary ?? bgTaskStateText(task)}</div>
      )}
    </div>
  );
}

export function BgTasksPanel(props: {
  sessionId: string;
  tasks: BgTaskRecord[];
  messagesByTask: Record<string, GuiChatMessage[]>;
  cwd?: string;
  workspaceId?: string;
  open: boolean;
  /** usePresence 的 stage（进出场；由宿主 Area 驱动） */
  stage: 'enter' | 'in' | 'out';
  onClose: () => void;
  /** 面板根节点外露（宿主 portal 渲染时用于外点判定） */
  outerRef?: (node: HTMLDivElement | null) => void;
}): React.JSX.Element | null {
  const { sessionId, tasks, messagesByTask, open, onClose } = props;
  // 订阅语言切换：bgTaskStateText 用非响应式 shared t，切语言时靠本组件重渲生效
  useTranslation();
  const [activeId, setActiveId] = useState<string | null>(null);
  /** 拖拽后的显式尺寸（null = 用 CSS 默认拉伸） */
  const [size, setSize] = useState<{ w: number; h: number } | null>(savedSize);
  const popRef = useRef<HTMLDivElement | null>(null);
  const setRoot = (node: HTMLDivElement | null): void => {
    popRef.current = node;
    props.outerRef?.(node);
  };

  useLayoutEffect(() => {
    const panel = popRef.current;
    const shell = panel?.closest('.chat-input-shell');
    if (!panel || !shell) return;
    const surface = shell.closest('.chat-surface-view');
    const updateRoom = (): void => {
      const anchor = shell.getBoundingClientRect();
      if (anchor.width === 0) return;
      const top = Math.max(0, surface?.getBoundingClientRect().top ?? 0);
      panel.style.setProperty('--bg-tasks-room', `${Math.max(0, anchor.top - top)}px`);
    };
    updateRoom();
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updateRoom);
    observer?.observe(shell);
    if (surface) observer?.observe(surface);
    window.addEventListener('resize', updateRoom);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateRoom);
    };
  }, []);

  // 右上角拖拽：横向拖改宽（右缘跟手）、纵向拖改高（顶缘跟手，底边锚定在输入壳上缘）
  const onResizeStart = (e: React.PointerEvent<HTMLDivElement>): void => {
    const el = popRef.current;
    if (!el) return;
    e.preventDefault();
    const startW = el.offsetWidth;
    const startH = el.offsetHeight;
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev: PointerEvent): void => {
      setSize({
        w: clamp(startW + (ev.clientX - sx), BG_SIZE_MIN.w, Math.max(BG_SIZE_MIN.w + 40, window.innerWidth - 60)),
        h: clamp(startH + (sy - ev.clientY), BG_SIZE_MIN.h, Math.max(BG_SIZE_MIN.h + 40, window.innerHeight - 140))
      });
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSize((s) => {
        savedSize = s;
        try {
          localStorage.setItem(BG_SIZE_KEY, JSON.stringify(s));
        } catch {
          /* ignore */
        }
        return s;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // 默认选中最新任务；列表变化时尽量保持
  const effectiveId = useMemo(() => {
    if (tasks.some((t) => t.id === activeId)) return activeId;
    return tasks[0]?.id ?? null;
  }, [tasks, activeId]);
  const active = tasks.find((t) => t.id === effectiveId) ?? null;

  const kill = (taskId: string): void => {
    void window.api.bgTasks.kill(taskId);
  };

  return (
    <div
      className="bg-tasks-pop mp-pop mp-pop-up"
      role="dialog"
      aria-label={t('后台任务')}
      data-mp-stage={props.stage}
      ref={setRoot}
      style={size ? { width: size.w, height: size.h } : undefined}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) onClose();
      }}
    >
      {tasks.length === 0 ? (
        <div className="empty-hint bg-task-empty">
          {t('暂无后台任务。可以让 Agent 在后台跑命令或设定时提醒。')}
        </div>
      ) : (
        <div className="bg-tasks-body">
          <aside className="bg-task-sidebar" aria-label={t('后台任务')}>
            <div className="bg-task-list">
              {tasks.map((task) => (
                <TaskListItem
                  key={task.id}
                  task={task}
                  active={task.id === effectiveId}
                  onSelect={() => setActiveId(task.id)}
                  onRemove={() => void window.api.bgTasks.remove(task.id)}
                />
              ))}
            </div>
            <div className="bg-task-sidebar-actions">
              {active?.status === 'running' && active.kind !== 'timer' ? (
                <button type="button" className="bg-btn danger ghost" onClick={() => kill(active.id)}>
                  {t('终止')}
                </button>
              ) : null}
              <button
                type="button"
                className="bg-btn ghost"
                disabled={tasks.every((task) => task.status === 'running')}
                onClick={() => void window.api.bgTasks.clearFinished(sessionId)}
              >
                {t('清除已完成')}
              </button>
            </div>
          </aside>
          {active ? (
            <div className="bg-task-detail">
              {active.kind === 'subagent' ? (
                <SubagentDetail
                  taskId={active.id}
                  parentSessionId={sessionId}
                  messages={messagesByTask[active.id] ?? []}
                  status={active.status}
                  cwd={props.cwd}
                  workspaceId={props.workspaceId}
                />
              ) : active.kind === 'shell' ? (
                <ShellDetail key={active.id} task={active} sessionId={sessionId} workspaceId={props.workspaceId} open={open} />
              ) : (
                <TimerDetail task={active} onCancel={() => kill(active.id)} />
              )}
              {active.status !== 'running' && active.kind === 'subagent' && active.summary ? (
                <div className="bg-task-result">{active.summary}</div>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      <div className="bg-tasks-resizer" onPointerDown={onResizeStart} title={t('拖动调整大小')} />
    </div>
  );
}
