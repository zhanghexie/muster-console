/** Explicit modes and run filters are strict; other calls retain legacy target-based behavior. */
export function validateObserveMode(args: Record<string, unknown>): void {
  if (args.queueId !== undefined) {
    if (typeof args.queueId !== 'string' || !args.queueId.trim() || (args.mode !== undefined && args.mode !== 'detail') ||
        Object.keys(args).some(key => args[key] !== undefined && !['queueId', 'workspaceId', 'mode'].includes(key))) {
      throw new Error('queueId selects an exact delegation. Only workspaceId and mode=detail may be supplied with it.');
    }
    return;
  }
  const workflowRunId = args.workflowRunId;
  const selected = String(args.sessionId ?? '').trim() || String(args.externalSessionId ?? '').trim();
  const self = selected === 'scheduler' || selected.startsWith('orchestrator:');
  if (args.deliveryCursor !== undefined && (!selected || self || typeof args.deliveryCursor !== 'string' ||
      !/^(?:session|[1-9]\d{0,8}\.[a-f0-9]{64})$/.test(args.deliveryCursor)))
    throw new Error('deliveryCursor requires the same Worker detail and a valid continuation.');
  if (args.deliverySources !== undefined && (typeof args.deliverySources !== 'boolean' || !self) ||
      args.sourceOffset !== undefined && (args.deliverySources !== true || !Number.isSafeInteger(args.sourceOffset) || Number(args.sourceOffset) < 0) ||
      args.target !== undefined && (!selected || self || typeof args.target !== 'string' || !args.target.trim() || args.includeGit !== true))
    throw new Error('Delivery sources require scheduler detail. A merge target requires Worker detail with includeGit=true.');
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
