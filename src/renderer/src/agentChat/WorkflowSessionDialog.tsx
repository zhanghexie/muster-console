import React, { useRef } from 'react';
import { createPortal } from 'react-dom';
import type { SessionMeta } from '../../../shared/types';
import { usePresenceValue } from '../components/motion';
import { useModalFocus } from '../hooks/useModalFocus';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';

export function WorkflowSessionDialog({ session, trigger, onClose, renderSession }: {
  session: SessionMeta | null;
  trigger: HTMLElement | null;
  onClose: () => void;
  renderSession: (session: SessionMeta) => React.ReactNode;
}): React.JSX.Element | null {
  const dialog = useRef<HTMLDivElement>(null);
  const backdropPress = useRef<{ x: number; y: number } | null>(null);
  const { presence, value } = usePresenceValue(session);
  const active = !!session && presence.mounted && presence.stage !== 'out';
  useModalFocus(active, document.getElementById('root'), dialog, trigger);
  useOverlayDismiss(active, onClose);
  if (!active) backdropPress.current = null;
  if (!value || !presence.mounted) return null;
  // The session's menus and confirmations portal to the app overlay stack.
  return createPortal(<div className="modal-mask workflow-session-mask mp-scrim" data-overlay-root
    {...presence.spread} {...(!active ? { inert: '', 'aria-hidden': true } : {})}
    onPointerDown={event => {
      backdropPress.current = active && event.button === 0 && event.target === event.currentTarget
        ? { x: event.clientX, y: event.clientY } : null;
    }}
    onPointerCancel={() => { backdropPress.current = null; }}
    onClick={event => {
      const press = backdropPress.current;
      backdropPress.current = null;
      if (event.target !== event.currentTarget) return;
      event.stopPropagation();
      if (!active || !press || Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 4) return;
      const hit = document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target;
      if (hit === event.currentTarget) onClose();
    }}>
    <div ref={dialog} tabIndex={-1} className="center-panel workflow-session-dialog mp-panel" {...presence.spread}
      role="dialog" aria-modal="true" aria-label={value.name} aria-keyshortcuts="Escape">
      <div className="workflow-session-content" key={value.id}>{renderSession(value)}</div>
    </div>
  </div>, document.body);
}
