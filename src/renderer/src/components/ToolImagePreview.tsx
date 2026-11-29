import React from 'react';
import { useTranslation } from 'react-i18next';
import { localMarkdownImageUrl } from '../chatSurface/localMarkdownImage';
import { ImageLightbox } from './ImageLightbox';

/**
 * Codex `image_generation` 的工具卡内联缩略图。
 *
 * 槽位固定 168×168（`.tool-image-thumb` 与 `.tool-image-preview-fallback` 同尺寸）：
 * 加载中、加载失败、路径不可渲染都占同一高度，聊天滚动/流式追加时不会布局跳动。
 * 失败态明确给出路径，不静默吞掉（生成图被清理、权限不足时用户要能定位文件）。
 */
export function ToolImagePreview({
  path,
  prompt
}: {
  path: string;
  prompt?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const src = localMarkdownImageUrl(path);
  // 失败按具体 src 记账而非布尔：换路径自然复位，无需 effect 同步
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);
  const alt = prompt?.trim() || t('生成的图片');
  if (!src || failedSrc === src) {
    return (
      <div className="tool-image-preview-fallback" role="status">
        <span>
          {t('图片不存在或无法读取')}
          <span className="tool-image-preview-path">{path}</span>
        </span>
      </div>
    );
  }
  return (
    <div className="tool-image-preview">
      <button
        type="button"
        className="tool-image-thumb"
        title={alt}
        aria-label={t('点击查看大图')}
        onClick={(event) => {
          // 工具卡 summary 在外层：缩略图点击不能顺带展开/收起详情
          event.preventDefault();
          event.stopPropagation();
          setOpen(true);
        }}
      >
        <img src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailedSrc(src)} />
      </button>
      <ImageLightbox src={open ? src : null} alt={alt} onClose={() => setOpen(false)} />
    </div>
  );
}