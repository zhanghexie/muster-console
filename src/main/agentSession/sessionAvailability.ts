import { t } from '../../shared/i18n';
import type { SessionMeta } from '../../shared/types';

export function assertGuiSessionAvailable(session: SessionMeta | undefined): asserts session is SessionMeta {
  if (!session || session.hidden) throw new Error(t('这条会话已不可用，请从工作会话列表打开其他会话。'));
  if (session.worktreeCleanupPending) throw new Error(t('这条会话正在清理，请等当前操作完成后再试。'));
  if (session.archived) throw new Error(t('这条会话已归档，请在归档列表中恢复后再试。'));
}
