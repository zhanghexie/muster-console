import type { ReactNode, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { PhoneIcon } from '../agentApps/AgentPhone';
import { IconRefresh } from '../components/icons';

export function SchedulerPanelHeader({ actions, identity, tools }: {
  actions: ReactNode;
  identity: ReactNode;
  tools: ReactNode;
}) {
  return <header className="agent-header">
    <div className="agent-panel-title-row">
      <div className="agent-panel-side-left agent-panel-main-actions">{actions}</div>
      {identity}
      <div className="agent-panel-tools-right">{tools}</div>
    </div>
  </header>;
}

export function SchedulerResetButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return <button type="button" className="agent-chat-clear-btn agent-panel-icon-btn"
    aria-label={t('重置')} title={t('清空聊天并开始新 Pi 会话')} disabled={disabled} onClick={onClick}>
    <IconRefresh size={18} />
  </button>;
}

export function SchedulerMemoryButton({ open, disabled, controls, triggerRef, onClick }: {
  open: boolean;
  disabled: boolean;
  controls: string;
  triggerRef: RefObject<HTMLButtonElement>;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return <button type="button" ref={triggerRef} className="agent-chat-clear-btn agent-memory-toggle"
    aria-label={t(open ? '收起记忆子系统' : '打开记忆子系统')}
    title={t('记忆子系统')} aria-expanded={open} aria-controls={controls} disabled={disabled} onClick={onClick}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 5a3 3 0 0 0-5.8-1 3.5 3.5 0 0 0-3.4 5.3 4 4 0 0 0 .5 7.5 3.5 3.5 0 0 0 5.2 3.5A3 3 0 0 0 12 18V5Zm0 0a3 3 0 0 1 5.8-1 3.5 3.5 0 0 1 3.4 5.3 4 4 0 0 1-.5 7.5 3.5 3.5 0 0 1-5.2 3.5A3 3 0 0 1 12 18" />
      <path d="M6.2 4A3 3 0 0 1 7 7m-4.2 2.3A3 3 0 0 1 6 10m-2.7 6.8A3 3 0 0 0 7 15m1.5 5.3A3 3 0 0 1 9 17m8.8-13A3 3 0 0 0 17 7m4.2 2.3A3 3 0 0 0 18 10m2.7 6.8A3 3 0 0 1 17 15m-1.5 5.3A3 3 0 0 0 15 17" />
    </svg>
  </button>;
}

export function SchedulerPhoneButton({ open, disabled, triggerRef, onClick }: {
  open: boolean;
  disabled: boolean;
  triggerRef: RefObject<HTMLButtonElement>;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  return <button type="button" ref={triggerRef} className="agent-chat-clear-btn agent-phone-toggle"
    aria-label={t(open ? '收起手机应用' : '打开手机应用')} title={t('调度的手机')}
    aria-expanded={open} disabled={disabled} onClick={onClick}><PhoneIcon /></button>;
}
