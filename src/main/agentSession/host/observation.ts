import type { HostCore } from './internal';
import { clipObservationText, observeReply } from '../../../shared/sessionObservation';
import { historyNewestFirst } from './historyRead';
import type { WorkflowTurnEvidence } from '../../../shared/workflowReport';

/** Read the exact reply and its preceding non-queued input, including after a restart. */
export function observeDeliveryReply(host: HostCore, sessionId: string, replyId: string) {
  let reply: ReturnType<typeof observeReply> = null;
  for (const message of historyNewestFirst(host, sessionId)) {
    if (!reply) {
      if (message.role === 'assistant' && message.id === replyId)
        reply = observeReply([message], host.entries.get(sessionId)?.assistant?.id);
    } else if (message.role === 'user' && !message.queued) {
      return { reply, inputId: message.id, fromWorkerTask: !!message.workerTask || message.source === 'scheduler' || !!message.host };
    }
  }
  return;
}

/** Exact, read-only turn projection. A reused session can contain multiple runs. */
export function observeWorkflowTurn(host: HostCore, sessionId: string, messageId: string): WorkflowTurnEvidence | undefined {
  for (const message of historyNewestFirst(host, sessionId)) {
    if (message.role !== 'assistant' || message.id !== messageId) continue;
    const reply = observeReply([message])?.text.trim();
    const files = message.turnChanges?.state === 'ready' ? message.turnChanges.files.slice(0, 40)
      .map(({ path, kind, diffOmitted }) => ({ path, kind, diffOmitted })) : undefined;
    const commands = message.parts.flatMap(part => {
      if (part.kind !== 'tool') return [];
      const tool = part.tool;
      const command = tool.input?.command ?? tool.input?.cmd;
      if (typeof command !== 'string' || !/(?:bash|shell|terminal|exec_command|powershell|pwsh|run_command)$/i.test(tool.name)) return [];
      return [{ id: tool.id, command: clipObservationText(command, 600).text, status: tool.status,
        ...(tool.output ? { output: clipObservationText(tool.output, 1600, true).text } : {}) }];
    }).slice(-10);
    return { sessionId, messageId, reply, finished: typeof message.finishedAt === 'number', files, commands };
  }
  return undefined;
}

/** Read only: no open/connect, provider lookup, repair or state mutation. */
export function observe(host: HostCore, sessionId: string) {
  const entry=host.entries.get(sessionId);
  let lastReply:ReturnType<typeof observeReply>=null;
  let updatedAt=entry?.messages.at(-1)?.ts;
  for(const message of historyNewestFirst(host,sessionId)){
    updatedAt??=message.ts;
    if(message.role!=='assistant'||message.id===entry?.assistant?.id)continue;
    const candidate=observeReply([message],entry?.assistant?.id);
    if(typeof message.finishedAt==='number'&&Number.isFinite(message.finishedAt)){lastReply=candidate;break;}
    if(!lastReply&&candidate)lastReply=candidate;
  }
  return {busy:entry?.busy??false,lastReply,
    retry:entry?.busy&&entry.assistant?.retryHint?{attempt:entry.turnRetryAttempt,message:entry.assistant.retryHint}:null,
    updatedAt:Math.max(updatedAt??0,lastReply?.finishedAt??0)};
}

/** Inspect host settlement independently of reply text or a newer turn. */
export function observeTurnOutcome(host: HostCore, sessionId: string, assistantMessageId?: string): {
  status: 'running' | 'completed' | 'failed'; error?: string;
} {
  const entry = host.entries.get(sessionId);
  if (entry?.busy && (!assistantMessageId || entry.assistant?.id === assistantMessageId)) return { status: 'running' };
  for (const message of historyNewestFirst(host, sessionId)) {
    if (message.role !== 'assistant' || (assistantMessageId && message.id !== assistantMessageId)) continue;
    if (typeof message.finishedAt !== 'number' || !Number.isFinite(message.finishedAt)) {
      if (assistantMessageId) break;
      continue;
    }
    return message.error || message.aborted ? { status: 'failed', error: message.error } : { status: 'completed' };
  }
  return { status: 'running' };
}
