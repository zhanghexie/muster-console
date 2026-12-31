import React from 'react';
import { useTranslation } from 'react-i18next';
import { buildExternalFileUrl } from '../../../shared/filePreview';
import type { ToolCallRecord } from '../../../shared/types';
import { localToolImagePath } from '../chatSurface/generatedImageSource';
import { filePreviewUrl } from '../filePreviewUrl';
import { AnimatedDetails } from './AnimatedDetails';
import { IconChevronDown, IconImage } from './icons';
import { ImageLightbox } from './ImageLightbox';

type Preview = { src: string; name: string };

export function hasViewedImage(call: ToolCallRecord): boolean {
  return call.status === 'ok' && !!(call.viewedImagePath || call.externalViewedImagePath);
}

const Thumbnail = React.memo(function Thumbnail({ path, index, onOpen }: {
  path: string;
  index: number;
  onOpen: (image: Preview) => void;
}) {
  const { t } = useTranslation();
  const [failed, setFailed] = React.useState(false);
  const name = path.split(/[\\/]/).at(-1) || path;
  // The host supplies a literal filesystem path. Encode exactly once, including '%' and '#'.
  const src = filePreviewUrl(buildExternalFileUrl(path));
  if (failed) return (
    <span className="viewed-image is-missing" role="status" title={path}>
      {t('图片不存在或无法读取')}
      <span>{name}</span>
    </span>
  );
  return (
    <button type="button" className="viewed-image" title={path}
      aria-label={t('放大第 {{n}} 张图片（{{name}}）', { n: index + 1, name })}
      onClick={event => { event.stopPropagation(); onOpen({ src, name }); }}>
      <img src={src} alt={name} height={80} loading="lazy" decoding="async" onError={() => setFailed(true)} />
    </button>
  );
});

export function ViewedImages({ calls, streaming }: { calls: readonly ToolCallRecord[]; streaming?: boolean }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = React.useState(true);
  const [preview, setPreview] = React.useState<Preview | null>(null);
  const [loaded, setLoaded] = React.useState<ReadonlySet<string>>(() => new Set());
  const follow = React.useRef(true);
  const images = calls.flatMap(call => {
    if (!hasViewedImage(call)) return [];
    const path = localToolImagePath(call.externalViewedImagePath ?? call.viewedImagePath);
    return path ? [{ key: call.id + '\0' + path, path, external: !!call.externalViewedImagePath }] : [];
  });
  // Approve only the exact calls visible at click time, never later streamed images.
  const pending = images.filter(image => image.external && !loaded.has(image.key));
  // Follow new results horizontally until the reader scrolls back. Never move the transcript.
  const followLatest = React.useCallback((strip: HTMLDivElement | null) => {
    if (strip && streaming && follow.current) strip.scrollLeft = strip.scrollWidth;
  }, [streaming, images.length]);
  if (!images.length) return null;
  const label = images.length === 1 ? t('已查看 1 张图片') : t('已查看 {{n}} 张图片', { n: images.length });
  return (
    <>
      <AnimatedDetails className="viewed-images" open={expanded} onToggle={setExpanded}
        summary={<><IconImage size={16} />{label}<IconChevronDown size={14} /></>}>
        {pending.length > 0 && (
          <button type="button" className="ui-btn tiny viewed-images-load" disabled={!expanded}
            title={pending.map(image => image.path).join('\n')}
            onClick={event => {
              event.stopPropagation();
              setLoaded(new Set(images.filter(image => image.external).map(image => image.key)));
            }}>
            {pending.length === 1 ? t('加载工作区外的 1 张图片') : t('加载工作区外的 {{n}} 张图片', { n: pending.length })}
          </button>
        )}
        {images.length > pending.length && <div className="viewed-images-strip" ref={followLatest} {...(!expanded ? { inert: '' } : {})}
          onLoadCapture={event => followLatest(event.currentTarget)}
          onScroll={({ currentTarget: strip }) => {
            follow.current = strip.scrollWidth - strip.clientWidth - strip.scrollLeft < 2;
          }}>
          {images.map(({ key, path, external }, index) => !external || loaded.has(key) ? (
            <Thumbnail key={key} path={path} index={index} onOpen={setPreview} />
          ) : null)}
        </div>}
      </AnimatedDetails>
      <ImageLightbox src={preview?.src ?? null} alt={preview?.name} onClose={() => setPreview(null)} />
    </>
  );
}
