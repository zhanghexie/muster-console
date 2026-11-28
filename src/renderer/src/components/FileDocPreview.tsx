import { BrandLoading } from './BrandLoader';
import React, { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { buildExternalFileUrl } from '../../../shared/filePreview';
import { buildWorkspaceMediaUrl } from '../../../shared/mediaKinds';
import { filePreviewUrl } from '../filePreviewUrl';
import { formatBytes, SHEET_MAX_ROWS, useFileDocumentPreview, type DocKind } from '../hooks/useFileDocumentPreview';
import { useScopedState } from '../hooks/useScopedState';

const sheetTabScroll = { block: 'nearest', inline: 'nearest', container: 'nearest' } as const;

/**
 * Office / 归档族预览：经 muster-ws:// 或 muster-ext:// 取字节，渲染层解析。
 * - word(docx)：docx-preview 版式渲染（懒加载）
 * - sheet(xlsx/xls/csv)：SheetJS 解析 → React 表格（懒加载，行数截断）
 * - slides(pptx)：自研大纲提取（zip → slideN.xml → <a:t> 文本段）
 * - archive(zip/tar/gz)：自研解析器列条目清单
 */
export function FileDocPreview({
  workspaceId,
  rootId,
  path,
  kind,
  external
}: {
  workspaceId: string;
  rootId?: string;
  path: string;
  kind: DocKind;
  external?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const wordHostRef = useRef<HTMLDivElement>(null);
  const sheetId = useId();
  const fileName = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path;
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : '';
  const src = filePreviewUrl(external ? buildExternalFileUrl(path) : buildWorkspaceMediaUrl(workspaceId, path, rootId));
  const { error, loading, sheets, slides, entries } = useFileDocumentPreview(src, kind, ext, fileName, wordHostRef);
  const [activeSheet, setActiveSheet] = useScopedState([src, kind, ext, fileName, t], 0);
  const [focusedSheet, setFocusedSheet] = useScopedState<number | undefined>([src, kind, ext, fileName, t], undefined);

  if (error) {
    return (
      <div className="file-media file-media-error">
        <p className="file-media-error-title">{t('无法预览')}</p>
        <p className="file-media-error-desc">{error}</p>
        <p className="file-media-error-meta">{fileName}</p>
      </div>
    );
  }

  return (
    <div className={`file-doc file-doc-${kind}`}>
      {kind === 'word' ? (
        <>
          {loading ? <p className="file-doc-note"><BrandLoading>{t('解析文档中…')}</BrandLoading></p> : null}
          <div className="file-doc-word" ref={wordHostRef} />
        </>
      ) : null}

      {kind === 'sheet' && sheets ? (
        <>
          {sheets.length > 1 ? (
            <div className="file-doc-sheet-tabs" role="tablist" aria-label={fileName}
              onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setFocusedSheet(undefined);
              }}>
              {sheets.map((s, i) => (
                <button
                  key={s.name}
                  type="button"
                  role="tab"
                  id={`${sheetId}-tab-${i}`}
                  aria-controls={`${sheetId}-panel-${i}`}
                  aria-selected={i === activeSheet}
                  className="file-doc-sheet-tab"
                  tabIndex={i === (focusedSheet ?? activeSheet) ? 0 : -1}
                  onFocus={event => {
                    setFocusedSheet(i);
                    event.currentTarget.scrollIntoView(sheetTabScroll);
                  }}
                  onKeyDown={event => {
                    const count = sheets.length;
                    let next: number;
                    switch (event.key) {
                      case 'Home': next = 0; break;
                      case 'End': next = count - 1; break;
                      case 'ArrowLeft': next = (i + count - 1) % count; break;
                      case 'ArrowRight': next = (i + 1) % count; break;
                      default: return;
                    }
                    event.preventDefault();
                    const tab = event.currentTarget.parentElement?.children[next] as HTMLButtonElement | undefined;
                    tab?.focus();
                  }}
                  onClick={event => {
                    setActiveSheet(i);
                    event.currentTarget.scrollIntoView(sheetTabScroll);
                  }}
                >
                  {s.name}
                </button>
              ))}
            </div>
          ) : null}
          {sheets[activeSheet]?.truncated ? (
            <p className="file-doc-note is-notice">
              {t('已截断：仅显示前 {{n}} 行', { n: SHEET_MAX_ROWS })}
            </p>
          ) : null}
          {sheets.map(({ name, rows }, i) => (
            <div key={name} id={`${sheetId}-panel-${i}`} className="file-doc-sheet"
              role={sheets.length > 1 ? 'tabpanel' : 'region'}
              aria-labelledby={sheets.length > 1 ? `${sheetId}-tab-${i}` : undefined}
              aria-label={sheets.length === 1 ? name : undefined}
              tabIndex={i === activeSheet ? 0 : undefined}
              hidden={i !== activeSheet}>
              {i === activeSheet ? (
                <table>
                  <tbody>
                    {rows.map((cells, row) => (
                      <tr key={row}>
                        {cells.map(cell => (
                          <td key={cell.address} rowSpan={cell.rows} colSpan={cell.columns}>
                            {cell.link ? <a href={cell.link} target="_blank" rel="noreferrer noopener">{cell.text}</a> : cell.text}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          ))}
        </>
      ) : null}

      {kind === 'slides' && slides ? (
        slides.length === 0 ? (
          <p className="file-doc-note">{t('未在文档中找到幻灯片文本')}</p>
        ) : (
          <div className="file-doc-slides">
            <p className="file-doc-note">
              {t('大纲预览 · 共 {{n}} 张幻灯片', { n: slides.length })}
            </p>
            {slides.map((s) => (
              <div key={s.n} className="file-doc-slide">
                <span className="file-doc-slide-n">{s.n}</span>
                <div className="file-doc-slide-text">
                  {s.texts.length > 0 ? (
                    <>
                      <p className="file-doc-slide-title">{s.texts[0]}</p>
                      {s.texts.length > 1 ? (
                        <p className="file-doc-slide-body">{s.texts.slice(1).join('\n')}</p>
                      ) : null}
                    </>
                  ) : (
                    <p className="file-doc-slide-body">{t('（空白页）')}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      ) : null}

      {kind === 'archive' && entries ? (
        entries.length === 0 ? (
          <p className="file-doc-note">{t('空压缩包')}</p>
        ) : (
          <table className="file-doc-archive">
            <thead>
              <tr>
                <th scope="col">{t('条目')}</th>
                <th scope="col" className="num">{t('大小')}</th>
                <th scope="col">{t('修改时间')}</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e, i) => (
                <tr key={`${e.name}:${i}`} className={e.isDir ? 'is-dir' : undefined}>
                  <td className="name" title={e.name}>
                    {e.name}
                  </td>
                  <td className="num">{e.isDir ? '' : formatBytes(e.size)}</td>
                  <td>{e.lastModified}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      ) : null}

      {loading && kind !== 'word' ? <p className="file-doc-note"><BrandLoading>{t('解析文件中…')}</BrandLoading></p> : null}
    </div>
  );
}
