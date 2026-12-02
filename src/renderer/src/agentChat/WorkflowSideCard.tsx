import React, { useId, useLayoutEffect, useRef } from 'react';
import { t } from '../../../shared/i18n';
import { IconClose } from '../components/icons';
import { usePresence } from '../components/motion';
import { useDomEvent } from '../hooks/useDomEvent';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { isInsideOverlay } from '../keybindings/overlayStack';
import './WorkflowWorkspaceLayout.css';

export function WorkflowSideCard({
  open, visible = true, title, label, subtitle, actions, footer, children, onClose, closeLabel, className, id, contentKey, role = 'dialog'
}: {
  open: boolean;
  visible?: boolean;
  title: string;
  label?: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  onClose: () => void;
  closeLabel?: string;
  className?: string;
  id?: string;
  contentKey?: string;
  role?: 'dialog' | 'tabpanel';
}): React.JSX.Element | null {
  const card = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const blankPress = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const headingId = useId();
  const shown = open && visible;
  const presence = usePresence(shown);
  const interactive = shown && presence.mounted && presence.stage !== 'out';
  const dismiss = (): void => {
    if (card.current?.contains(document.activeElement)) trigger.current?.focus({ preventScroll: true });
    onClose();
  };

  useLayoutEffect(() => {
    if (!interactive) {
      blankPress.current = null;
      return;
    }
    const current = document.activeElement;
    if (!(current instanceof HTMLElement) || card.current?.contains(current)) return;
    trigger.current = current;
    if (role === 'dialog' && current.matches(':focus-visible')) closeButton.current?.focus({ preventScroll: true });
  }, [interactive, role]);

  useOverlayDismiss(interactive, dismiss);
  const outside = (target: EventTarget | null): boolean => target instanceof Element
    && !card.current?.contains(target) && !isInsideOverlay(target)
    && !target.closest('button, a, input, textarea, select, summary, label, [contenteditable], [role="button"], [role="tab"]');
  const documentTarget = interactive ? document : null;
  useDomEvent(documentTarget, 'pointerdown', event => {
    blankPress.current = event.button === 0 && outside(event.target)
      ? { pointerId: event.pointerId, x: event.clientX, y: event.clientY } : null;
  }, true);
  useDomEvent(documentTarget, 'pointermove', event => {
    const press = blankPress.current;
    if (press && press.pointerId === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= 4) {
      blankPress.current = null;
    }
  }, true);
  useDomEvent(documentTarget, 'pointerup', event => {
    const press = blankPress.current;
    if (!press || press.pointerId !== event.pointerId) return;
    blankPress.current = null;
    const atRelease = document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target;
    if (outside(atRelease) &&
      Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) dismiss();
  }, true);
  useDomEvent(documentTarget, 'pointercancel', event => {
    if (blankPress.current?.pointerId === event.pointerId) blankPress.current = null;
  }, true);

  if (!presence.mounted) return null;
  return <section ref={card} id={id} role={role} aria-label={label} aria-labelledby={label ? undefined : headingId}
    className={`workflow-side-card mp-panel${className ? ` ${className}` : ''}`}
    data-overlay-root="" aria-hidden={!interactive || undefined} {...presence.spread} {...(!interactive ? { inert: '' } : {})}>
    <header className="workflow-side-card-header">
      <div className="workflow-side-card-heading">
        <h2 id={headingId} title={title}>{title}</h2>
        {subtitle && <div className="workflow-side-card-subtitle">{subtitle}</div>}
      </div>
      <div className="workflow-side-card-actions">
        {actions}
        <button ref={closeButton} type="button" className="modal-close" aria-label={closeLabel ?? t('关闭')} onClick={dismiss}>
          <IconClose size={16} />
        </button>
      </div>
    </header>
    <div key={contentKey} className="workflow-side-card-body workflow-workspace-scroll" tabIndex={0}>{children}</div>
    {footer && <footer className="workflow-side-card-footer">{footer}</footer>}
  </section>;
}
