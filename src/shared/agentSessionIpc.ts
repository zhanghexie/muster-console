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
