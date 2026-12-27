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
  const follow = React.useRef(true);
  const images = calls.flatMap(call => {
    const path = call.status === 'ok' && localToolImagePath(call.viewedImagePath);
    return path ? [{ id: call.id, path }] : [];
  });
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
        <div className="viewed-images-strip" ref={followLatest} {...(!expanded ? { inert: '' } : {})}
          onLoadCapture={event => followLatest(event.currentTarget)}
          onScroll={({ currentTarget: strip }) => {
            follow.current = strip.scrollWidth - strip.clientWidth - strip.scrollLeft < 2;
          }}>
          {images.map(({ id, path }, index) => (
            <Thumbnail key={id + ':' + path} path={path} index={index} onOpen={setPreview} />
          ))}
        </div>
      </AnimatedDetails>
      <ImageLightbox src={preview?.src ?? null} alt={preview?.name} onClose={() => setPreview(null)} />
    </>
  );
}
