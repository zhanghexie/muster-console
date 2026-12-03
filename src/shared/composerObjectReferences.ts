import { sha256Hex } from './declarationTrust';
/** Self-contained draft references. No content, permissions or separate persisted registry. */
export type ComposerObjectReference =
  | { kind: 'session'; workspaceId: string; sessionId: string; title: string }
  | { kind: 'file'; workspaceId: string; rootId: string; relativePath: string; title: string; directory: boolean; rootsRevision?: number; format: 'at' | 'file' }
  | { kind: 'open-tab'; workspaceId: string; tabId: string; title: string;
      target: { kind: 'web'; browserId: string; urlDigest: string } | { kind: 'git'; repoPath: string } | { kind: 'diff'; repoPath: string; filePath: string; staged: boolean } };

export const composerBrowserUrlDigest = (url: string): string => sha256Hex(url);
export function composerBrowserLabel(title: string, url: string): string {
  try { const parsed = new URL(url); return title && title !== url ? title : parsed.hostname || '网页'; } catch { return '网页'; }
}

const bounded = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 4096 && !/[\u0000-\u001f]/u.test(v);
/** Pick fields explicitly: pasted tokens never smuggle extra content into a restored reference. */
export function parseComposerObjectReference(value: unknown): ComposerObjectReference | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!bounded(v.workspaceId) || !bounded(v.title)) return null;
  if (v.kind === 'session' && bounded(v.sessionId)) return { kind: 'session', workspaceId: v.workspaceId, sessionId: v.sessionId, title: v.title };
  if (v.kind === 'file' && bounded(v.rootId) && typeof v.relativePath === 'string' && v.relativePath.length <= 4096 &&
      !/[\u0000-\u001f\\]/u.test(v.relativePath) && !v.relativePath.startsWith('/') && !/^[A-Za-z]:/.test(v.relativePath) &&
      !v.relativePath.split('/').some(part => part === '..' || part.toLowerCase() === '.muster') && typeof v.directory === 'boolean' && (v.format === 'at' || v.format === 'file') &&
      (v.rootsRevision === undefined || Number.isSafeInteger(v.rootsRevision) && Number(v.rootsRevision) >= 0)) {
    return { kind: 'file', workspaceId: v.workspaceId, rootId: v.rootId, relativePath: v.relativePath, title: v.title,
      directory: v.directory, format: v.format, ...(v.rootsRevision !== undefined ? { rootsRevision: Number(v.rootsRevision) } : {}) };
  }
  if (v.kind !== 'open-tab' || !bounded(v.tabId) || !v.target || typeof v.target !== 'object') return null;
  const t = v.target as Record<string, unknown>;
  const base = { kind: 'open-tab' as const, workspaceId: v.workspaceId, tabId: v.tabId, title: v.title };
  if (t.kind === 'web' && bounded(t.browserId) && typeof t.urlDigest === 'string' && /^[a-f0-9]{64}$/.test(t.urlDigest)) {
    return { ...base, target: { kind: 'web', browserId: t.browserId, urlDigest: t.urlDigest } };
  }
  if (t.kind === 'git' && bounded(t.repoPath)) return { ...base, target: { kind: 'git', repoPath: t.repoPath } };
  if (t.kind === 'diff' && bounded(t.repoPath) && bounded(t.filePath) && typeof t.staged === 'boolean') return { ...base, target: { kind: 'diff', repoPath: t.repoPath, filePath: t.filePath, staged: t.staged } };
  return null;
}

export function encodeComposerObjectReference(reference: ComposerObjectReference): string {
  const clean = parseComposerObjectReference(reference);
  if (!clean) throw new Error('Invalid composer object reference');
  return `[@object:${encodeURIComponent(JSON.stringify(clean))}]`;
}
export function composerObjectReferences(text: string): Array<{ start: number; end: number; reference: ComposerObjectReference }> {
  const out: ReturnType<typeof composerObjectReferences> = [];
  for (const m of text.matchAll(/\[@object:([^\]\r\n]+)\]/g)) {
    try {
      const reference = parseComposerObjectReference(JSON.parse(decodeURIComponent(m[1])));
      if (reference) out.push({ start: m.index!, end: m.index! + m[0].length, reference });
    } catch { /* Malformed pasted tokens remain ordinary text. */ }
  }
  return out;
}
/** Locator only. Receiving host must re-check identity and scope before any read. */
export function composerObjectReferenceText(reference: ComposerObjectReference): string {
  if (reference.kind === 'file') throw new Error('File references require host path validation before expansion');
  if (reference.kind === 'session') return `[Session reference: ${JSON.stringify({ workspaceId: reference.workspaceId, sessionId: reference.sessionId, title: reference.title })}; read on demand using host.sessions.observe; CLI content is terminal output.]`;
  return `[Open tab reference: ${JSON.stringify(reference)}; use host.panel.run action=list to recheck this tab before reading with available tools; no page or editor content attached.]`;
}
export function expandComposerObjectReferences(text: string): string {
  let out = '', cursor = 0;
  for (const item of composerObjectReferences(text)) {
    out += text.slice(cursor, item.start) + composerObjectReferenceText(item.reference);
    cursor = item.end;
  }
  return out + text.slice(cursor);
}

/** Display-only queue/dialog summary. Send, edit and persistence retain the original token. */
export function summarizeComposerObjectReferences(text: string): string {
  let out = '', cursor = 0;
  for (const item of composerObjectReferences(text)) {
    out += text.slice(cursor, item.start) + '@' + item.reference.title;
    cursor = item.end;
  }
  return out + text.slice(cursor);
}
