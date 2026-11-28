import { useEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { CellObject, WorkSheet } from 'xlsx';
import { DOC_PREVIEW_CAP, type PreviewKind } from '../../../shared/filePreview';
import { listZipEntries, type ZipEntry } from '../../../shared/archiveZip';
import { listGzipEntries, listTarEntries, type TarEntry } from '../../../shared/archiveTar';
import { pptxOutline, type PptxSlide } from '../../../shared/pptxOutline';

export type DocKind = Extract<PreviewKind, 'word' | 'sheet' | 'slides' | 'archive'>;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** 表格视图单表最大行数（超出截断并提示），防止超大 sheet 撑爆 DOM */
export const SHEET_MAX_ROWS = 5000;

interface SheetData {
  name: string;
  rows: SheetCell[][];
  truncated: boolean;
}

interface SheetCell {
  address: string;
  text: string;
  link?: string;
  rows?: number;
  columns?: number;
}

function workbookLink(target?: string): string | undefined {
  if (!target) return undefined;
  try {
    const url = new URL(target);
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:') return url.href;
  } catch {
    // Relative and internal workbook links have no destination in this preview.
  }
  return undefined;
}

function readSheet(XLSX: typeof import('xlsx'), worksheet: WorkSheet, name: string): SheetData {
  const { decode_range, encode_cell, format_cell } = XLSX.utils;
  const reference = worksheet['!ref'];
  if (!reference) return { name, rows: [], truncated: false };
  const { s: start, e: end } = decode_range(reference);
  const lastRow = Math.min(end.r, start.r + SHEET_MAX_ROWS - 1);
  const merges = worksheet['!merges'] ?? [];
  const rows: SheetCell[][] = [];
  for (let row = start.r; row <= lastRow; row++) {
    const cells: SheetCell[] = [];
    const rowMerges = merges.filter(({ s, e }) => row >= s.r && row <= e.r);
    for (let column = start.c; column <= end.c; column++) {
      const merge = rowMerges.find(({ s, e }) => column >= s.c && column <= e.c);
      if (merge && (row !== merge.s.r || column !== merge.s.c)) continue;
      const address = encode_cell({ r: row, c: column });
      const cell: CellObject | undefined = worksheet[address];
      cells.push({
        address,
        text: cell?.v == null ? '' : String(format_cell(cell)),
        link: workbookLink(cell?.l?.Target),
        rows: merge ? Math.min(lastRow, merge.e.r) - row + 1 : undefined,
        columns: merge ? Math.min(end.c, merge.e.c) - column + 1 : undefined
      });
    }
    rows.push(cells);
  }
  return { name, rows, truncated: lastRow < end.r };
}

/**
 * Own the fetch, parser and disposable Word DOM target for the current preview.
 */
export function useFileDocumentPreview(src: string, kind: DocKind, ext: string, fileName: string, wordHostRef: RefObject<HTMLDivElement | null>) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sheets, setSheets] = useState<SheetData[] | null>(null);
  const [slides, setSlides] = useState<PptxSlide[] | null>(null);
  const [entries, setEntries] = useState<(ZipEntry | TarEntry)[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let wordTarget: HTMLDivElement | undefined;
    setLoading(true);
    setError(null);
    setSheets(null);
    setSlides(null);
    setEntries(null);

    void (async () => {
      try {
        const res = await fetch(src, { signal });
        if (signal.aborted) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const cap = DOC_PREVIEW_CAP[kind];
        const lenHeader = Number(res.headers.get('content-length') ?? '0');
        if (lenHeader > cap) {
          throw new Error(t('文件过大（超过 {{cap}}），无法预览', { cap: formatBytes(cap) }));
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        if (signal.aborted) return;
        if (buf.byteLength > cap) {
          throw new Error(t('文件过大（超过 {{cap}}），无法预览', { cap: formatBytes(cap) }));
        }

        if (kind === 'word') {
          if (ext !== 'docx') throw new Error(t('仅支持 .docx（旧版 .doc 请先转换格式）'));
          const { renderAsync } = await import('docx-preview');
          if (signal.aborted || !wordHostRef.current) return;
          // The library can write to its target after parsing has started and the effect has closed.
          wordTarget = document.createElement('div');
          wordHostRef.current.appendChild(wordTarget);
          await renderAsync(buf.buffer, wordTarget, undefined, {
            inWrapper: true,
            ignoreLastRenderedPageBreak: true,
            useBase64URL: true,
            // The library otherwise creates an unsandboxed iframe for embedded HTML.
            renderAltChunks: false
          });
          if (signal.aborted) return;
          setLoading(false);
          return;
        }

        if (kind === 'sheet') {
          const XLSX = await import('xlsx');
          if (signal.aborted) return;
          // CSV 是文本：显式按 UTF-8 解码成字符串再解析（type:'array' 走码页猜测，
          // 中文在默认 1252 码页下乱码）；xlsx/xls 保持二进制读取
          const wb =
            ext === 'csv'
              ? XLSX.read(new TextDecoder('utf-8').decode(buf), { type: 'string', cellHTML: false })
              : XLSX.read(buf, { type: 'array', cellHTML: false });
          setSheets(wb.SheetNames.map(name => readSheet(XLSX, wb.Sheets[name], name)));
          setLoading(false);
          return;
        }

        if (kind === 'slides') {
          if (ext !== 'pptx') throw new Error(t('仅支持 .pptx（旧版 .ppt 请先转换格式）'));
          // 渲染层懒加载 fflate：注入 inflate，shared 解析器保持零依赖
          const { inflateSync } = await import('fflate');
          if (signal.aborted) return;
          const list = pptxOutline(buf, inflateSync);
          setSlides(list);
          setLoading(false);
          return;
        }

        // archive：按扩展名分流 zip / tar / gz
        let list: (ZipEntry | TarEntry)[];
        if (ext === 'zip') {
          list = listZipEntries(buf);
        } else if (ext === 'tar') {
          list = listTarEntries(buf);
        } else if (ext === 'gz' || ext === 'tgz') {
          list = await listGzipEntries(buf, fileName);
        } else {
          throw new Error(t('暂不支持该压缩格式'));
        }
        if (signal.aborted) return;
        setEntries(list);
        setLoading(false);
      } catch (err) {
        if (signal.aborted) return;
        controller.abort(); // Stop the response body after an early HTTP or size rejection.
        setError(String((err as Error)?.message ?? err));
        setLoading(false);
      }
    })();

    return () => {
      controller.abort();
      wordTarget?.remove();
    };
  }, [src, kind, ext, fileName, t]);

  return { error, loading, sheets, slides, entries };
}
