import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useChatSurfaceSnapshot } from '../chatSurface/ChatSurfaceView';
import type { MemoryCuratorSurface } from '../chatSurface/memoryCuratorSurface';
import { MemoryCuratorView } from '../components/MemoryCuratorView';
import { IconChevronDown, IconRefresh } from '../components/icons';
import type { Presence } from '../components/motion';
import type { ChatResetTarget } from '../components/ChatResetDialog';

export function SchedulerMemorySheet({ workspaceId, cwd, id, sheetRef, surface, presence, open, live, onReset, onClose }: {
  workspaceId: string;
  cwd?: string;
  id: string;
  sheetRef: RefObject<HTMLElement>;
  surface: MemoryCuratorSurface;
  presence: Presence;
  open: boolean;
  live: boolean;
  onReset: (target: ChatResetTarget) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { busy } = useChatSurfaceSnapshot(surface);
  return <div className="agent-memory-sheet-host" hidden={!presence.mounted} data-memory-stage={presence.stage}>
    <div className="agent-memory-sheet-backdrop mp-scrim" {...presence.spread} aria-hidden="true" />
    <section ref={sheetRef} id={id} data-agent-purpose="memory" className="agent-memory-sheet mp-panel"
      role="dialog" aria-label={t('记忆子系统')} tabIndex={-1}
      aria-hidden={!open} {...presence.spread} {...(!open ? { inert: '' } : {})}>
      <header className="agent-memory-sheet-header">
        <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" aria-label={t('重置记忆会话')}
          title={t('清空记忆对话，不删除已保存的记忆')} disabled={busy || !open}
          onClick={() => onReset({ workspaceId, purpose: 'memory', surface })}><IconRefresh size={18} /></button>
        <h2>{t('记忆子系统')}</h2>
        <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn" aria-label={t('关闭记忆子系统')}
          title={t('收起')} disabled={!open} onClick={onClose}><IconChevronDown size={18} /></button>
      </header>
      <MemoryCuratorView surface={surface} workspaceId={workspaceId} cwd={cwd} active={live && open} disabled={!open} />
    </section>
  </div>;
}
