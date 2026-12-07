import { assignExpertFriend, createExpertFriend, deleteExpertFriend, editExpertFriend, getExpertFriend, getExpertWorker, listExpertFriends,
  recordsForExpert, reportExpertStatus, requireExpertCaller, requireExpertScheduler, setExpertFriendState, takeOverExpertWorker } from '../../expertFriends';
import type { AppContext } from '../../context';
import type { ExpertAssignmentPhase, ExpertFriendState } from '../../../shared/expertFriends';
import { chatHost } from './chat';
import { sessionsHost } from './sessions';
import { observeHost } from '../../sessions/observe';

function schedulerTarget(ctx: AppContext, id: string) {
  return getExpertFriend(ctx, requireExpertScheduler(), id);
}

export const expertsHost = {
  'experts.list': (ctx: AppContext, args: { includeArchived?: boolean }) =>
    listExpertFriends(ctx, requireExpertScheduler(), args.includeArchived === true),
  'experts.inspect': (ctx: AppContext, args: { expertId: string }) =>
    recordsForExpert(ctx, schedulerTarget(ctx, args.expertId)),
  'experts.create': (ctx: AppContext, args: { name: string; specialty: string; functions?: string[]; references?: string[]; rootId?: string }) =>
    createExpertFriend(ctx, requireExpertScheduler(), args),
  'experts.update': (ctx: AppContext, args: { expertId: string; name?: string; specialty?: string; functions?: string[]; references?: string[] }) =>
    editExpertFriend(ctx, schedulerTarget(ctx, args.expertId), args),
  'experts.assign': (ctx: AppContext, args: { expertId: string; goal: string; acceptance: string; instructions?: string }) =>
    assignExpertFriend(ctx, schedulerTarget(ctx, args.expertId), { ...args, instructions: args.instructions ?? '' }),
  'experts.setState': (ctx: AppContext, args: { expertId: string; state: ExpertFriendState }) =>
    setExpertFriendState(ctx, schedulerTarget(ctx, args.expertId), args.state),
  'experts.delete': (ctx: AppContext, args: { expertId: string }, invocation?: { signal?: AbortSignal }) =>
    deleteExpertFriend(ctx, schedulerTarget(ctx, args.expertId), invocation?.signal),
  'experts.takeOver': async (ctx: AppContext, args: { expertId: string; target: 'worker' | 'automation'; id: string }) => {
    const expert = schedulerTarget(ctx, args.expertId);
    if (args.target === 'worker') return takeOverExpertWorker(ctx, expert, args.id);
    return ctx.tasks.takeOverExpertTask(args.id, expert.id, expert.workspaceId);
  },
  'experts.status': (ctx: AppContext, args: { phase: ExpertAssignmentPhase; text: string }) =>
    reportExpertStatus(ctx, requireExpertCaller(ctx), args.phase, args.text),
  'experts.workers': async (ctx: AppContext, args: { action: 'list' | 'observe' | 'stop' | 'recover' | 'archive'; workerId?: string }) => {
    const expert = requireExpertCaller(ctx);
    if (args.action === 'list') return recordsForExpert(ctx, expert).workers;
    const worker = getExpertWorker(ctx, expert, args.workerId ?? '');
    if (args.action === 'observe') {
      return observeHost(ctx, { mode: 'detail', sessionId: worker.id, includeHistory: true });
    }
    if (args.action === 'stop') return chatHost['sessions.interrupt'](ctx, { sessionId: worker.id });
    if (args.action === 'recover') return sessionsHost['sessions.recoverInterrupted'](ctx, { sessionId: worker.id, select: false });
    if (args.action === 'archive') {
      if (['starting', 'working', 'quiet'].includes(worker.lifecycle ?? '') || ctx.agentSessions?.isBusy(worker.id)) {
        throw new Error('Stop or finish the Worker before archiving it.');
      }
      const archived = ctx.sessions.setArchived(worker.id, true);
      return { workerId: archived.id, archived: archived.archived };
    }
    throw new Error('Unknown expert Worker action.');
  }
};
