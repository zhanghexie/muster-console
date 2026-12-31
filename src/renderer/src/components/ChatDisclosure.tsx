import { useRef, useState, type ReactNode } from 'react';
import { useScrollEdges } from '../hooks/useScrollEdges';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { AnimatedDetails } from './AnimatedDetails';
import { IconChevronDown } from './icons';

// Mount the observers with the scroll area, never for closed transcript rows.
function DisclosureScroll({ label, children }: { label: string; children: ReactNode }) {
  const edges = useScrollEdges();
  return <div className="chat-disclosure-scroll" ref={edges} role="region" aria-label={label}>
    {children}
  </div>;
}

/** Inline mail and host reminders share the same keyboard, motion and reading behavior. */
export function ChatDisclosure({ className, bodyClassName, summary, label, onOpen, children }: {
  className: string;
  bodyClassName?: string;
  summary: ReactNode;
  label: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const [focusedInDialog, setFocusedInDialog] = useState(false);
  function close() {
    row.current?.querySelector('summary')?.focus();
    setOpen(false);
  }
  // In an expert conversation, dismiss the focused row before the surrounding dialog.
  useOverlayDismiss(open && focusedInDialog, close);
  return <div className="chat-disclosure" ref={row}
    onFocus={event => setFocusedInDialog(!!event.currentTarget.closest('[role="dialog"]'))}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setFocusedInDialog(false);
    }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    <AnimatedDetails className={className} open={open} onToggle={next => {
      setOpen(next);
      if (next) onOpen?.();
    }} summary={<>
      {summary}
      <IconChevronDown size={14} className="chat-disclosure-chevron" />
    </>}>
      <div className={`chat-text chat-disclosure-body${bodyClassName ? ' ' + bodyClassName : ''}`} {...(!open && { inert: '' })}>
        <DisclosureScroll label={label}>{children}</DisclosureScroll>
      </div>
    </AnimatedDetails>
  </div>;
}
