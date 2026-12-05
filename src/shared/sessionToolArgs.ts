/** Explicit modes and run filters are strict; other calls retain legacy target-based behavior. */
export function validateObserveMode(args: Record<string, unknown>): void {
  const workflowRunId = args.workflowRunId;
  if (workflowRunId !== undefined && (typeof workflowRunId !== 'string' || !workflowRunId.trim())) {
    throw new Error('workflowRunId must be a non-empty string.');
  }
  if (args.mode === undefined && workflowRunId === undefined) return;
  const target = Boolean(String(args.sessionId ?? '').trim() || String(args.externalSessionId ?? '').trim());
  const inferredMode = target ? 'detail' : 'directory';
  const mode = args.mode === undefined ? inferredMode : args.mode;
  if (mode !== 'directory' && mode !== 'detail') throw new Error('mode must be directory or detail.');
  if (mode === 'detail' && !target) throw new Error('detail requires sessionId or externalSessionId.');
  const incompatible = mode === 'directory'
    ? ['sessionId', 'externalSessionId', 'includeGit', 'includeHistory', 'historyLimit', 'facts']
    : ['includeArchived', 'includeShell', 'archivedOnly', 'lastUsedBefore', 'nameContains', 'shortId', 'worktreePath', 'workflowRunId', 'limit', 'offset'];
  const keys = incompatible.filter(key => args[key] !== undefined);
  if (keys.length) throw new Error(`${mode} does not accept: ${keys.join(', ')}.`);
}

/** Translate unambiguous model-facing offsets into the existing mailbox contract. */
export function normalizeMailboxOffsets<T extends { messageId?: string; offset?: number; listOffset?: number; bodyOffset?: number; cursor?: string; includeBody?: boolean; box?: string }>(args: T): T {
  if (args.listOffset === undefined && args.bodyOffset === undefined) return args;
  const body = Boolean(args.messageId);
  if (body && args.listOffset !== undefined) throw new Error('listOffset cannot be used with messageId; use bodyOffset.');
  if (!body && args.bodyOffset !== undefined) throw new Error('bodyOffset requires messageId.');
  if (args.cursor !== undefined) throw new Error('Use cursor continuation or an explicit offset, not both.');
  if (!body && (args.includeBody === true || (args.includeBody !== false && args.box !== 'sent'))) {
    throw new Error('listOffset is for summary lists (includeBody=false or default sent); batch/wait reads use cursor.');
  }
  const offset = body ? args.bodyOffset! : args.listOffset!;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Offset must be a non-negative safe integer.');
  if (args.offset !== undefined && args.offset !== offset) throw new Error('Legacy offset conflicts with the explicit offset.');
  const { listOffset: _list, bodyOffset: _body, ...rest } = args;
  return { ...rest, offset } as T;
}
