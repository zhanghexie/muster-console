/** Renderer arguments become one IPC payload on both desktop and Web. */
export function abortPayload(sessionId: string, opts?: { holdQueue?: boolean }) {
  return opts?.holdQueue === true ? { sessionId, holdQueue: true } : sessionId;
}

export function recallAbortedPayload(sessionId: string, messageId?: string) {
  return { sessionId, ...(messageId !== undefined && { messageId }) };
}

export function planActionPayload(sessionId: string, action: 'execute' | 'abandon' | 'revise',
  messageId?: string, feedback?: string) {
  return { sessionId, action, ...(messageId !== undefined && { messageId }), ...(feedback !== undefined && { feedback }) };
}

export const sessionPayloads = {
  setNativeConfig: (sessionId: string, change: import('./nativeSessionConfig').NativeConfigChange) => ({ sessionId, change }),
  setModelParameters: (sessionId: string, changes: Record<string, string | null>) => ({ sessionId, changes }),
  setMode: (sessionId: string, mode: import('./types').GuiWorkerMode) => ({ sessionId, mode }),
  listCodexModels: (target: string | { workspaceId: string; rootId: string; rootsRevision?: number }, refresh?: boolean) => ({
    ...(typeof target === 'string' ? { sessionId: target } : { source: target }), refresh
  }),
  setPiMode: (sessionId: string, modeId: string) => ({ sessionId, modeId }),
  setThinking: (sessionId: string, level: import('./types').GuiThinkingLevel | null) => ({ sessionId, level }),
  cancelQueued: (sessionId: string, messageId: string) => ({ sessionId, messageId }),
  editQueued: (sessionId: string, messageId: string, text: string) => ({ sessionId, messageId, text }),
  reorderQueued: (sessionId: string, orderedIds: string[]) => ({ sessionId, orderedIds }),
  fork: (sessionId: string, uptoMessageId?: string) => ({ sessionId, uptoMessageId }),
};
