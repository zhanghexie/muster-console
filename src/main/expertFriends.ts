import { randomInt } from 'node:crypto';
import { EXPERT_NAME_LIMIT, MAX_EXPERT_FRIENDS, expertFriendInstructions, type ExpertFriendDetails,
  type ExpertFriendProfile, type ExpertFriendProfileInput, type ExpertFriendState, type ExpertFriendSummary } from '../shared/expertFriends';
import { getSubagentCharacter, SUBAGENT_CHARACTERS } from '../shared/subagentCharacters';
import type { SessionMeta } from '../shared/types';
import { currentAgentSessionId, currentAgentWorkspaceId, isSchedulerInvocation } from './agent/agentScope';
import type { AppContext } from './context';
import { deliverAgentMessage, readAgentLedgerFor } from './messages/deliver';
import { requestMailboxWake } from './messages/wake';
import { readAgentMessageBody } from './metaAgent/messageStore';

export type ExpertSession = SessionMeta & { expertFriend: ExpertFriendProfile; workspaceId: string };

function isExpert(session: SessionMeta | undefined): session is ExpertSession {
  return !!session?.expertFriend && !!session.workspaceId;
}

export function expertCaller(ctx: Pick<AppContext, 'sessions'>): ExpertSession | undefined {
  const id = currentAgentSessionId();
  const session = id && ctx.sessions.peek?.(id);
  return session && isExpert(session) ? session : undefined;
}

export function requireExpertCaller(ctx: AppContext): ExpertSession {
  const expert = expertCaller(ctx);
  if (!expert || expert.expertFriend.state !== 'active' || expert.archived) {
    throw new Error('This operation requires an active expert friend.');
  }
  return expert;
}

export function requireExpertScheduler(): string {
  const workspaceId = currentAgentWorkspaceId();
  if (!isSchedulerInvocation() || currentAgentSessionId() || !workspaceId) {
    throw new Error('Only the workspace scheduler can manage expert friends.');
  }
  return workspaceId;
}

export function getExpertFriend(ctx: Pick<AppContext, 'sessions'>, workspaceId: string, id: string): ExpertSession {
  const session = ctx.sessions.peek(id);
  if (!isExpert(session) || session.workspaceId !== workspaceId) throw new Error('Expert friend not found in this workspace.');
  return session;
}

function summarize(session: ExpertSession): ExpertFriendSummary {
  const { avatarId, state } = session.expertFriend;
  const instructions = expertFriendInstructions(session.expertFriend);
  return { avatarId, state, ...(instructions ? { instructions } : {}), id: session.id, workspaceId: session.workspaceId,
    name: session.name, createdAt: session.createdAt, runtimeId: session.runtime, cwd: session.cwd };
}

export function listExpertFriends(ctx: Pick<AppContext, 'sessions'>, workspaceId: string, includeArchived = false): ExpertFriendSummary[] {
  return ctx.sessions.listExpertFriends(workspaceId).filter(isExpert)
    .filter(session => includeArchived || session.expertFriend.state !== 'archived')
    .map(summarize);
}

export function recordsForExpert(ctx: AppContext, expert: ExpertSession): ExpertFriendDetails {
  return {
    expert: summarize(expert),
    workers: ctx.sessions.listByWorkspace(expert.workspaceId)
      .filter(worker => worker.parentSessionId === expert.id)
      .map(({ id, name, lifecycle, archived }) => ({ id, name, status: lifecycle, archived })),
    automations: ctx.tasks.list(expert.workspaceId).filter(task => task.expertSessionId === expert.id)
      .map(({ id, name, enabled, nextRunAt, lastResult }) => ({ id, name, enabled, nextRunAt, lastResult,
        runs: ctx.tasks.listRuns(id).slice(-3).reverse().map(({ id, startedAt, status, sessionId }) => ({ id, startedAt, status, sessionId }))
      }))
  };
}

const rosterWrites = new WeakMap<AppContext['sessions'], Map<string, Promise<unknown>>>();

async function writeExpertRoster<T>(ctx: AppContext, workspaceId: string, write: () => Promise<T>): Promise<T> {
  let queues = rosterWrites.get(ctx.sessions);
  if (!queues) rosterWrites.set(ctx.sessions, queues = new Map());
  const pending = (queues.get(workspaceId) ?? Promise.resolve()).catch(() => {}).then(write);
  queues.set(workspaceId, pending);
  try { return await pending; }
  finally { if (queues.get(workspaceId) === pending) queues.delete(workspaceId); }
}

function validateExpertProfile(name: string, avatarId?: string): void {
  if (!name) throw new Error('Provide a name for the expert friend.');
  if (name.length > EXPERT_NAME_LIMIT) throw new Error(`Use at most ${EXPERT_NAME_LIMIT} characters for the name.`);
  if (avatarId !== undefined && !getSubagentCharacter(avatarId)) throw new Error('Choose a built-in expert avatar.');
}

export function createExpertFriend(ctx: AppContext, workspaceId: string, input: ExpertFriendProfileInput & { rootId?: string }): Promise<ExpertFriendSummary> {
  return writeExpertRoster(ctx, workspaceId, async () => {
    const roster = listExpertFriends(ctx, workspaceId);
    const name = input.name.trim();
    const instructions = input.instructions?.trim() || undefined;
    validateExpertProfile(name, input.avatarId);
    const existing = roster.find(expert => expert.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      const sameAvatar = input.avatarId === undefined || input.avatarId === existing.avatarId;
      const sameInstructions = input.instructions === undefined || instructions === existing.instructions;
      if (sameAvatar && sameInstructions) return existing;
      throw new Error('An expert friend with this name already exists.');
    }
    if (roster.length >= MAX_EXPERT_FRIENDS) throw new Error('当前工作区已有 7 位专家朋友，归档一位后可再创建。');
    const available = SUBAGENT_CHARACTERS.filter(character => !roster.some(expert => expert.avatarId === character.id));
    const selection = ctx.store.loadSchedulerHarnesses()[workspaceId];
    const runtime = selection?.harness.runtimeId ?? 'pi';
    const model = selection
      ? selection.model && { providerId: selection.model.providerId, modelId: selection.model.modelId }
      : ctx.store.loadAgentModels()[workspaceId];
    const expertFriend: ExpertFriendProfile = {
      avatarId: input.avatarId ?? available[randomInt(available.length)].id, state: 'active',
      ...(instructions ? { instructions } : {})
    };
    const created = await ctx.sessions.createTerminal({
      name, workspaceId, rootId: input.rootId, runtime, expertFriend, activate: false, injectHostIntro: false,
      inheritMeta: {
        ...(model ? { modelOverride: model } : {}),
        ...(selection ? { modelParameters: selection.parameters, piModeId: selection.harness.acpPresetId } : { guiMode: 'standard' })
      }
    });
    return summarize(getExpertFriend(ctx, workspaceId, created.id));
  });
}

export function editExpertFriend(ctx: AppContext, { workspaceId, id }: ExpertSession, input: ExpertFriendProfileInput): Promise<ExpertFriendSummary> {
  return writeExpertRoster(ctx, workspaceId, async () => {
    const expert = getExpertFriend(ctx, workspaceId, id);
    const current = expert.expertFriend;
    if (current.state === 'archived' || expert.archived) throw new Error('This expert friend has been archived.');
    const name = input.name.trim();
    validateExpertProfile(name, input.avatarId);
    if (listExpertFriends(ctx, workspaceId).some(other => other.id !== id && other.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('An expert friend with this name already exists.');
    }
    await ctx.sessions.updateExpertFriend(id, current, {
      ...current, avatarId: input.avatarId ?? current.avatarId,
      ...(input.instructions !== undefined ? { instructions: input.instructions.trim() } : {})
    }, name);
    return summarize(getExpertFriend(ctx, workspaceId, id));
  });
}

export class ExpertHasDependentsError extends Error {}

export async function deleteExpertFriend(ctx: AppContext, expert: ExpertSession, signal?: AbortSignal): Promise<{ expertId: string; deleted: true }> {
  const { id, workspaceId } = expert;
  const validateOwnership = () => {
    const workers = ctx.sessions.listByWorkspace(workspaceId).filter(session => session.parentSessionId === id);
    const timers = ctx.tasks.list(workspaceId).filter(task => task.expertSessionId === id);
    if (workers.length || timers.length) {
      throw new ExpertHasDependentsError('Take over this expert’s Workers and timers first with experts.takeOver. Use experts.inspect to find their IDs.');
    }
  };
  await ctx.sessions.deleteExpertPermanently(id, workspaceId, validateOwnership, signal);
  return { expertId: id, deleted: true };
}

export async function setExpertFriendState(ctx: AppContext, expert: ExpertSession, state: ExpertFriendState): Promise<ExpertFriendSummary> {
  const current = expert.expertFriend;
  if (current.state !== state) {
    if (current.state === 'archived') throw new Error('This expert friend has been archived.');
    if (state === 'archived') {
      const detail = recordsForExpert(ctx, expert);
      if (detail.workers.some(worker => !worker.archived) || detail.automations.some(task => task.enabled)) {
        throw new Error('Archive or take over the expert’s Workers and disable or take over its active timers first.');
      }
    }
    await ctx.sessions.updateExpertFriend(expert.id, current, { ...current, state });
    ctx.tasks.refreshExpertTasks(expert.id);
    if (state === 'active') {
      requestMailboxWake(ctx, expert.id, expert.workspaceId);
    } else if (ctx.agentSessions?.isOpen(expert.id)) {
      await ctx.agentSessions.abort(expert.id, { holdQueue: true });
    }
  }
  return summarize(getExpertFriend(ctx, expert.workspaceId, expert.id));
}

export function getExpertWorker(ctx: AppContext, expert: ExpertSession, id: string): SessionMeta {
  const worker = ctx.sessions.get(id);
  if (!worker || worker.workspaceId !== expert.workspaceId || worker.parentSessionId !== expert.id || worker.expertFriend) {
    throw new Error('This Worker does not belong to the expert friend.');
  }
  return worker;
}

const workerMailQueues = new WeakMap<AppContext['sessions'], Map<string, Promise<unknown>>>();

/** Ownership changes and Worker sends share one queue for this Worker. */
export async function withExpertWorkerMailbox<T>(ctx: AppContext, id: string, action: () => Promise<T>): Promise<T> {
  let queues = workerMailQueues.get(ctx.sessions);
  if (!queues) workerMailQueues.set(ctx.sessions, queues = new Map());
  const pending = (queues.get(id) ?? Promise.resolve()).then(action, action);
  queues.set(id, pending);
  try { return await pending; }
  finally { if (queues.get(id) === pending) queues.delete(id); }
}

export function takeOverExpertWorker(ctx: AppContext, expert: ExpertSession, id: string): Promise<unknown> {
  return withExpertWorkerMailbox(ctx, id, async () => {
    const worker = getExpertWorker(ctx, expert, id);
    const pending = readAgentLedgerFor(ctx, expert.workspaceId).messages
      .filter(mail => mail.to === expert.id && mail.from === worker.id && !mail.read);
    for (const mail of pending) {
      const text = readAgentMessageBody('', expert.workspaceId, mail);
      await deliverAgentMessage(ctx, { from: expert.id, to: `orchestrator:${expert.workspaceId}`, workspaceId: expert.workspaceId,
        kind: 'handoff', subject: mail.subject, text, idempotencyKey: `expert-transfer:${mail.id}` });
    }
    await ctx.sessions.takeOverExpertWorker(expert.id, worker.id, expert.workspaceId);
    return { workerId: worker.id, owner: 'scheduler', unreadCount: pending.length };
  });
}
