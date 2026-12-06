import type { AppContext } from '../context';
import { getExpertFriend, listExpertFriends, recordsForExpert } from '../expertFriends';
import { handle } from './handle';

export function registerExpertFriendsIpc(ctx: AppContext): void {
  handle('expertFriends:list', (_event, workspaceId: string) => {
    if (typeof workspaceId !== 'string' || !ctx.workspaces.list().some(workspace => workspace.id === workspaceId)) return [];
    return listExpertFriends(ctx, workspaceId);
  });
  handle('expertFriends:detail', (_event, workspaceId: string, expertId: string) =>
    recordsForExpert(ctx, getExpertFriend(ctx, workspaceId, expertId)));
}
