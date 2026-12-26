import fs from 'node:fs';
import path from 'node:path';
import { mediaKindForPath } from '../../../shared/mediaKinds';
import { extractReadStatePath } from '../../../shared/readState';
import type { WorkspaceExecutionContext } from '../../../shared/workspaceExecutionContext';
import { pathInExecutionDirectories } from '../../workspaceExecutionContext';
import { isImageViewer } from '../drivers/toolImages';

function localImageFile(value: string): boolean {
  if (value.length > 1024 || /[\x00-\x1f]|^[\\/]{2}/.test(value) || mediaKindForPath(value) !== 'image') return false;
  // The preview protocol normalizes backslashes. On Unix they can be literal filename characters.
  if (path.sep === '/' && value.includes('\\')) return false;
  return !value.includes(':') || (path.sep === '\\' && /^[a-z]:[\\/][^:]*$/i.test(value));
}

/** Only successful reads with image evidence can become automatic previews.
 * Resolve once against the turn's directory snapshot, never the active workspace. */
export function viewedImagePath(
  tool: { name: string; input: Record<string, unknown> },
  result: { ok: boolean; readImage?: boolean },
  context: WorkspaceExecutionContext | undefined
): string | undefined {
  if (!result.ok || !context || (!result.readImage && !isImageViewer(tool.name))) return;
  const raw = extractReadStatePath(tool.input) ?? tool.input.image_path ?? tool.input.imagePath;
  if (typeof raw !== 'string' || !localImageFile(raw)) return;
  try {
    const file = fs.realpathSync.native(path.resolve(context.cwd, raw));
    if (!localImageFile(file) || !pathInExecutionDirectories(file, context.cwd, context.readableDirectories) ||
        !fs.statSync(file).isFile()) return;
    return file;
  } catch {
    // Cleanup, a detached root or an unreadable file must not interrupt the turn.
    return;
  }
}
