import { randomInt, randomUUID, createHash } from 'node:crypto';
import { EXPERT_NAME_LIMIT, EXPERT_SPECIALTY_LIMIT, MAX_EXPERT_FRIENDS, type ExpertAssignment, type ExpertFriendDetails,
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
  return { ...structuredClone(session.expertFriend), id: session.id, workspaceId: session.workspaceId,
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

type ProfileInput = ExpertFriendProfileInput & { functions?: string[]; references?: string[] };
const rosterWrites = new WeakMap<AppContext['sessions'], Map<string, Promise<unknown>>>();

async function writeExpertRoster<T>(ctx: AppContext, workspaceId: string, write: () => Promise<T>): Promise<T> {
  let queues = rosterWrites.get(ctx.sessions);
  if (!queues) rosterWrites.set(ctx.sessions, queues = new Map());
  const pending = (queues.get(workspaceId) ?? Promise.resolve()).catch(() => {}).then(write);
  queues.set(workspaceId, pending);
  try { return await pending; }
  finally { if (queues.get(workspaceId) === pending) queues.delete(workspaceId); }
}

function validateExpertProfile(name: string, specialty: string, avatarId?: string): void {
  if (!name || !specialty) throw new Error('Provide a name and specialty for the expert friend.');
  if (name.length > EXPERT_NAME_LIMIT || specialty.length > EXPERT_SPECIALTY_LIMIT) {
    throw new Error(`Use at most ${EXPERT_NAME_LIMIT} characters for the name and ${EXPERT_SPECIALTY_LIMIT} for the specialty.`);
  }
  if (avatarId !== undefined && !getSubagentCharacter(avatarId)) throw new Error('Choose a built-in expert avatar.');
}

export function createExpertFriend(ctx: AppContext, workspaceId: string, input: ProfileInput & { rootId?: string }): Promise<ExpertFriendSummary> {
  return writeExpertRoster(ctx, workspaceId, async () => {
    const roster = listExpertFriends(ctx, workspaceId);
    const name = input.name.trim();
    const specialty = input.specialty.trim();
    validateExpertProfile(name, specialty, input.avatarId);
    const existing = roster.find(expert => expert.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (existing.specialty === specialty && (input.avatarId === undefined || input.avatarId === existing.avatarId)) return existing;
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
      specialty, functions: uniqueTexts(input.functions), references: uniqueTexts(input.references),
      avatarId: input.avatarId ?? available[randomInt(available.length)].id, state: 'active'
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

function uniqueTexts(values?: string[]): string[] {
  return [...new Set((values ?? []).map(value => value.trim()).filter(Boolean))];
}

export function editExpertFriend(ctx: AppContext, { workspaceId, id }: ExpertSession, input: Partial<ProfileInput>): Promise<ExpertFriendSummary> {
  return writeExpertRoster(ctx, workspaceId, async () => {
    const expert = getExpertFriend(ctx, workspaceId, id);
    const current = expert.expertFriend;
    if (current.state === 'archived' || expert.archived) throw new Error('This expert friend has been archived.');
    const name = input.name?.trim() ?? expert.name;
    const specialty = input.specialty?.trim() ?? current.specialty;
    validateExpertProfile(name, specialty, input.avatarId);
    if (listExpertFriends(ctx, workspaceId).some(other => other.id !== id && other.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('An expert friend with this name already exists.');
    }
    await ctx.sessions.updateExpertFriend(id, current, {
      ...current, specialty, avatarId: input.avatarId ?? current.avatarId,
      functions: input.functions ? uniqueTexts(input.functions) : current.functions,
      references: input.references ? uniqueTexts(input.references) : current.references
    }, name);
    return summarize(getExpertFriend(ctx, workspaceId, id));
  });
}

export async function deleteExpertFriend(ctx: AppContext, expert: ExpertSession, signal?: AbortSignal): Promise<{ expertId: string; deleted: true }> {
  const { id, workspaceId } = expert;
  const validateOwnership = () => {
    const workers = ctx.sessions.listByWorkspace(workspaceId).filter(session => session.parentSessionId === id);
    const timers = ctx.tasks.list(workspaceId).filter(task => task.expertSessionId === id);
    if (workers.length || timers.length) {
      throw new Error('Take over this expert’s Workers and timers first with experts.takeOver. Use experts.inspect to find their IDs.');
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
    if (state === 'active' && current.assignment && current.assignment.phase !== 'completed') {
      // Save the continuation while paused so a crash leaves it waiting with the original mail.
      await deliverAgentMessage(ctx, { from: `orchestrator:${expert.workspaceId}`, to: expert.id,
        workspaceId: expert.workspaceId, kind: 'handoff',
        text: `Resume assignment ${current.assignment.id}: ${current.assignment.goal}. Review progress and unread Worker replies before continuing.`,
        idempotencyKey: `expert-resume:${current.assignment.id}:${current.pausedAt ?? 0}` });
    }
    await ctx.sessions.updateExpertFriend(expert.id, current,
      { ...current, state, pausedAt: state === 'paused' ? Date.now() : undefined });
    ctx.tasks.refreshExpertTasks(expert.id);
    if (state === 'active') {
      requestMailboxWake(ctx, expert.id, expert.workspaceId);
    } else if (ctx.agentSessions?.isOpen(expert.id)) {
      await ctx.agentSessions.abort(expert.id, { holdQueue: true });
    }
  }
  return summarize(getExpertFriend(ctx, expert.workspaceId, expert.id));
}

type AssignmentInput = Pick<ExpertAssignment, 'goal' | 'acceptance' | 'instructions'>;

export async function assignExpertFriend(ctx: AppContext, expert: ExpertSession, input: AssignmentInput): Promise<unknown> {
  const current = expert.expertFriend;
  if (current.state !== 'active') throw new Error('Resume this expert friend before assigning work.');
  const goal = input.goal.trim();
  const acceptance = input.acceptance.trim();
  if (!goal || !acceptance) throw new Error('Provide a goal and completion criteria.');
  const instructions = input.instructions.trim();
  const previous = current.assignment;
  let assignment = previous;
  if (!previous || previous.phase === 'completed') {
    assignment = { id: randomUUID(), goal, acceptance, instructions, createdAt: Date.now(), phase: 'working' };
    await ctx.sessions.updateExpertFriend(expert.id, current, { ...current, assignment });
  } else if (goal !== previous.goal || acceptance !== previous.acceptance) {
    throw new Error('This expert already owns an open assignment. Read its status before assigning a different goal.');
  }
  if (!assignment) throw new Error('Expert assignment was not recorded.');
  const metadata = getExpertFriend(ctx, expert.workspaceId, expert.id).expertFriend;
  const base = instructions === assignment.instructions;
  const text = base
    ? [
        `Expert friend: ${expert.name} · ${metadata.specialty}`,
        ...(metadata.functions.length ? [`Responsibilities: ${metadata.functions.join(', ')}`] : []),
        ...(metadata.references.length ? [`References to read as needed: ${metadata.references.join(', ')}`] : []),
        `Assignment ${assignment.id}: ${goal}`, `Completion criteria: ${acceptance}`,
        ...(instructions ? [instructions] : []),
        'Use host.experts.status to report significant progress, waiting, a blocker, or verified completion. Refer to ~/.muster/skills/experts/SKILL.md for the tool contract.'
      ].join('\n')
    : `Follow-up for assignment ${assignment.id}: ${instructions}`;
  const key = base ? assignment.id : `${assignment.id}:${contentKey(instructions)}`;
  const mail = await deliverAgentMessage(ctx, { from: `orchestrator:${expert.workspaceId}`, to: expert.id,
    workspaceId: expert.workspaceId, kind: 'handoff', text, idempotencyKey: `expert-assignment:${key}` });
  return { expertId: expert.id, assignmentId: assignment.id, messageId: mail.messageId, receipt: mail.receipt };
}

function contentKey(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 32);
}

export async function reportExpertStatus(ctx: AppContext, expert: ExpertSession, phase: ExpertAssignment['phase'], text: string): Promise<unknown> {
  const current = expert.expertFriend;
  const assignment = current.assignment;
  const report = text.trim();
  if (!assignment || !report) throw new Error('An assignment and a report are required.');
  if (assignment.phase === 'completed' && (phase !== 'completed' || assignment.report?.text !== report)) {
    throw new Error('This assignment has already been completed.');
  }
  if (assignment.phase !== phase || assignment.report?.text !== report) {
    await ctx.sessions.updateExpertFriend(expert.id, current, { ...current, assignment: {
      ...assignment, phase, report: { text: report, at: Date.now() }
    } });
  }
  if (phase === 'waiting') return { assignmentId: assignment.id, phase };
  const subject = `${expert.name} · ${phase === 'completed' ? '验收结论' : phase === 'blocked' ? '需要处理' : '进展'}`;
  const mail = await deliverAgentMessage(ctx, { from: expert.id, to: `orchestrator:${expert.workspaceId}`,
    workspaceId: expert.workspaceId, kind: 'notice', subject, text: report,
    idempotencyKey: `expert-report:${assignment.id}:${phase}:${contentKey(report)}` });
  return { assignmentId: assignment.id, phase, messageId: mail.messageId, receipt: mail.receipt };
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
