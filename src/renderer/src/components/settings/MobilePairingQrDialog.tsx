import { useId, useRef, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useNativeDialog } from '../../hooks/useNativeDialog';
import { useOverlayDismiss } from '../../keybindings/KeybindingHost';
import { IconClose } from '../icons';
import { usePresence } from '../motion';

function isOutsideDialog(event: MouseEvent<HTMLDialogElement>): boolean {
  const { currentTarget, target, clientX, clientY } = event;
  const bounds = currentTarget.getBoundingClientRect();
  return currentTarget === target && (clientX < bounds.left || clientX > bounds.right ||
    clientY < bounds.top || clientY > bounds.bottom);
}

export function MobilePairingQrDialog({ open, qrDataUrl, onDismiss, onClosed }: {
  open: boolean;
  qrDataUrl: string | null;
  onDismiss: () => void;
  onClosed: () => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  const presence = usePresence(open);
  useOverlayDismiss(open && presence.mounted && presence.stage !== 'out', onDismiss);
  useNativeDialog(dialog, presence.mounted, open);

  const fallbackLightDismiss = !('closedBy' in HTMLDialogElement.prototype);
  // Keep the shell connected through native close so the browser can restore focus.
  return createPortal(
    <dialog ref={dialog} className="modal mobile-remote-qr-preview mp-panel" aria-labelledby={headingId}
      data-overlay-root {...presence.spread} closedby="any"
      onCancel={event => { event.preventDefault(); onDismiss(); }}
      onClose={event => {
        if (event.currentTarget.open) return;
        onDismiss();
        onClosed();
      }}
      onPointerDown={fallbackLightDismiss ? event => {
        pressedOutside.current = event.button === 0 && isOutsideDialog(event);
      } : undefined}
      onClick={fallbackLightDismiss ? event => {
        if (pressedOutside.current && isOutsideDialog(event)) onDismiss();
        pressedOutside.current = false;
      } : undefined}>
      {presence.mounted && <>
        <div className="modal-head">
          <h1 id={headingId}>{t('手机 App 配对二维码')}</h1>
          <button type="button" className="modal-close" aria-label={t('关闭')} onClick={onDismiss} autoFocus>
            <IconClose size={16} />
          </button>
        </div>
        {qrDataUrl && <img className="mobile-remote-qr-image" src={qrDataUrl} alt={t('手机 App 配对二维码')} draggable={false} />}
      </>}
    </dialog>,
    document.body
  );
}
