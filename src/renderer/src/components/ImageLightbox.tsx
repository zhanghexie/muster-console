import React from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ZoomContent } from './ZoomContent';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';
import { usePresence } from './motion';

interface ImageLightboxProps {
  src: string | null;
  alt?: string;
  onClose: () => void;
}

/**
 * 聊天图片大图查看器：复用 mermaid 查看器的缩放/平移数学与 overlay 骨架
 * （滚轮缩放、拖动平移、Esc 关闭、适应窗口）。此前消息缩略图点击走
 * window.open(data:)，被主进程 setWindowOpenHandler 一律 deny——死交互。
 */
export function ImageLightbox({ src, alt, onClose }: ImageLightboxProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const open = Boolean(src);
  const presence = usePresence(open);
  useOverlayDismiss(open && presence.mounted && presence.stage !== 'out', onClose);
  if (!presence.mounted) return null;

  return createPortal(
    // Portal 事件仍沿组件树冒泡，拦住灯箱点击，避免触发消息宿主的行为。
    <div
      className="md-mermaid-overlay"
      data-overlay-root=""
      {...presence.spread}
      role="dialog"
      aria-modal="true"
      aria-label={t('图片查看')}
      aria-hidden={!open || undefined}
      {...(!open ? { inert: '' } : {})}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="mp-scrim-layer backdrop-blur-overlay mp-scrim" {...presence.spread} aria-hidden />
      {src ? <ZoomContent src={src} alt={alt} onClose={onClose} /> : null}
    </div>,
    document.body
  );
}
