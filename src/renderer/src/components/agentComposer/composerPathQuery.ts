import type { WorkspaceFileEntry } from '../../../../shared/types';

export function unquoteComposerQuery(query: string): string {
  return query.startsWith('"') ? query.slice(1).replace(/(?<!\\)"$/, '').replace(/\\"/g, '"') : query;
}

export function composerPathQuery(query: string): string {
  return unquoteComposerQuery(query).replace(/\\/g, '/');
}

export function formatComposerPathTrigger(path: string, directory = false): string {
  const value = directory ? path.replace(/\/?$/, '/') : path;
  if (!/[\s"]/.test(value)) return '@' + value;
  return '@"' + value.replace(/"/g, '\\"') + (directory ? '' : '"');
}

/** Tab uses an explicit choice, a unique match, or a shared prefix. */
export function completeComposerPath(
  query: string, files: readonly WorkspaceFileEntry[], chosen?: WorkspaceFileEntry
): { text: string; file?: WorkspaceFileEntry } | undefined {
  if (chosen) return { text: formatComposerPathTrigger(chosen.path, chosen.isDirectory), file: chosen };
  const prefix = query.toLowerCase();
  const candidates = files.filter(file => file.path.toLowerCase().startsWith(prefix));
  const directoryEnd = prefix.lastIndexOf('/') + 1;
  const children = candidates.filter(file => !file.path.slice(directoryEnd).includes('/'));
  const matches = children.length ? children : candidates;
  const first = matches[0] ?? (files.length === 1 ? files[0] : undefined);
  if (!first) return;
  if (matches.length <= 1) return { text: formatComposerPathTrigger(first.path, first.isDirectory), file: first };
  let length = first.path.length;
  const lower = first.path.toLowerCase();
  for (const file of matches.slice(1)) {
    const candidate = file.path.toLowerCase();
    length = Math.min(length, candidate.length);
    while (length > query.length && lower.slice(0, length) !== candidate.slice(0, length)) length--;
  }
  if (length > query.length) return { text: formatComposerPathTrigger(first.path.slice(0, length)) };
}
