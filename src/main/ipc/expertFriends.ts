import type { AppContext } from '../context';
import { t } from '../../shared/i18n';
import { createExpertFriend, deleteExpertFriend, ExpertHasDependentsError, editExpertFriend, getExpertFriend, listExpertFriends, recordsForExpert } from '../expertFriends';
import type { ExpertFriendProfileInput } from '../../shared/expertFriends';
import { handle } from './handle';

export function registerExpertFriendsIpc(ctx: AppContext): void {
  const workspaceExists = (id: string) => typeof id === 'string' && ctx.workspaces.list().some(workspace => workspace.id === id);
  handle('expertFriends:list', (_event, workspaceId: string) => {
    return workspaceExists(workspaceId) ? listExpertFriends(ctx, workspaceId) : [];
  });
  handle('expertFriends:detail', (_event, workspaceId: string, expertId: string) =>
    recordsForExpert(ctx, getExpertFriend(ctx, workspaceId, expertId)));
  handle('expertFriends:create', (_event, workspaceId: string, input: ExpertFriendProfileInput) => {
    if (!workspaceExists(workspaceId)) throw new Error('Workspace not found.');
    return createExpertFriend(ctx, workspaceId, profileInput(input));
  });
  handle('expertFriends:delete', async (_event, workspaceId: string, expertId: string) => {
    if (!workspaceExists(workspaceId)) throw new Error('Workspace not found.');
    const expert = getExpertFriend(ctx, workspaceId, expertId);
    try {
      await deleteExpertFriend(ctx, expert);
      return true;
    } catch (error) {
      if (error instanceof ExpertHasDependentsError) {
        throw new Error(t('请先让主调度接管这位专家的 Worker 和定时任务，再删除专家。'));
      }
      if (error instanceof Error && error.message === t('未确认永久删除会话。')) return false;
      throw error;
    }
  });
  handle('expertFriends:update', (_event, workspaceId: string, expertId: string, input: ExpertFriendProfileInput) => {
    if (!workspaceExists(workspaceId)) throw new Error('Workspace not found.');
    return editExpertFriend(ctx, getExpertFriend(ctx, workspaceId, expertId), profileInput(input));
  });
}

function profileInput(input: ExpertFriendProfileInput): ExpertFriendProfileInput {
  if (typeof input?.name !== 'string' ||
    (input.avatarId !== undefined && typeof input.avatarId !== 'string') ||
    (input.instructions !== undefined && typeof input.instructions !== 'string')) throw new Error('Invalid expert friend profile.');
  const { name, avatarId, instructions } = input;
  return { name, avatarId, instructions };
}
