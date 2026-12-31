import fs from 'node:fs';
import path from 'node:path';
import { mediaKindForPath } from '../../../shared/mediaKinds';
import { extractReadStatePath } from '../../../shared/readState';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import { pathInExecutionDirectories } from '../../workspaceExecutionContext';
import { isImageViewer } from '../drivers/toolImages';

/** Only the drive-letter form of the Windows extended path prefix is local. */
export function localViewedImageFile(value: string, platform = process.platform): string | undefined {
  if (value.length > 1024 || /[\x00-\x1f]/.test(value)) return;
  if (platform === 'win32' && /^\\\\\?\\[a-z]:\\/i.test(value)) {
    // Dropping the prefix must not change the meaning of a verbatim name.
    if (value.includes('/') || value.split('\\').some(part => /[. ]$/.test(part))) return;
    value = value.slice(4);
  }
  if (/^[\\/]{2}/.test(value) || mediaKindForPath(value) !== 'image') return;
  // The preview protocol normalizes backslashes. On Unix they can be literal filename characters.
  if (platform !== 'win32' && value.includes('\\')) return;
  if (value.includes(':') && !(platform === 'win32' && /^[a-z]:[\\/][^:]*$/i.test(value))) return;
  return value;
}

/** Resolve against the turn's directory snapshot, never the active workspace. */
export function viewedImageReference(
  tool: { name: string; input: Record<string, unknown> },
  result: { ok: boolean; readImage?: boolean; nativeImageViewPath?: string },
  context: WorkspaceExecutionContext | undefined
): { viewedImagePath: string } | { externalViewedImagePath: string } | undefined {
  if (!result.ok || !context || (!result.readImage && !isImageViewer(tool.name))) return;
  const raw = result.nativeImageViewPath ?? extractReadStatePath(tool.input) ?? tool.input.image_path ?? tool.input.imagePath;
  const source = typeof raw === 'string' && localViewedImageFile(raw);
  if (!source) return;
  try {
    const file = localViewedImageFile(fs.realpathSync.native(path.resolve(context.cwd, source)));
    if (!file || !fs.statSync(file).isFile()) return;
    if (pathInExecutionDirectories(file, context.cwd, context.readableDirectories)) return { viewedImagePath: file };
    // Native Codex can view screenshots outside the workspace. Keep them separate
    // so neither a read-like tool name nor MCP image bytes can trigger an external load.
    if (!result.nativeImageViewPath || !path.isAbsolute(source) || source.split(/[\\/]/).includes('..')) return;
    if (path.sep === '\\' && !/^[a-z]:[\\/]/i.test(source)) return;
    // A workspace symlink escape or a retargeted root must not become an external reference.
    for (const dir of context.readableDirectories) {
      const rel = path.relative(dir.path, source);
      if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)) return;
    }
    return { externalViewedImagePath: file };
  } catch {
    // Cleanup, a detached root or an unreadable file must not interrupt the turn.
    return;
  }
}
