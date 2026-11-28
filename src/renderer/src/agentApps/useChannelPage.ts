import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { AppQuery } from '../../../shared/agentApps';
import type { LogicalChannelMessage, LogicalChannelMessagePage } from '../../../shared/messagingChannels';
import type { PhoneRoute } from './presentation';
import { channelDiagnosticReason } from '../components/settings/logicalChannelClient';
import { localizeAppUserErrorText } from '../../../shared/appUserErrors';

/** Own the current inbox query and invalidate older pagination when its identity changes. */
export function useChannelPage({ active, workspaceId, route, searchTerm, unread, unprocessed, revision, attempt, query, pageRequest, setPage, setMessage, setSearchLimited, setPageBusy, setError }: {
  active: boolean; workspaceId: string; route: PhoneRoute; searchTerm: string; unread: boolean; unprocessed: boolean; revision: number; attempt: number; query: AppQuery;
  pageRequest: MutableRefObject<number>; setPage: Dispatch<SetStateAction<LogicalChannelMessagePage | undefined>>; setMessage: Dispatch<SetStateAction<LogicalChannelMessage | undefined>>; setSearchLimited: Dispatch<SetStateAction<boolean>>; setPageBusy: Dispatch<SetStateAction<boolean>>; setError: Dispatch<SetStateAction<string>>;
}): void {
  useEffect(() => {
    if (!active) return;
    let current = true;
    const token = ++pageRequest.current;
    const load = route.channelId && !(route.editCommand === 'send' && !route.entityId) || !route.channelId && searchTerm;
    setError(''); setPageBusy(!!load);
    if (!load) { setPage(undefined); setMessage(undefined); return; }
    void window.api.agentApps.query(workspaceId, query).then(result => {
      if (current && pageRequest.current === token) { setPage(result?.channelMessages); setMessage(result?.channelMessage); setSearchLimited(result?.searchLimited ?? false); }
    }).catch(error => { if (current) { setPage(undefined); setMessage(undefined); const message = error instanceof Error ? error.message : String(error); setError(/^(?:channel-|logical-channel-)\S+$/.test(message) ? channelDiagnosticReason(message) : localizeAppUserErrorText(message)); } })
      .finally(() => { if (current && pageRequest.current === token) setPageBusy(false); });
    return () => { current = false; pageRequest.current++; };
  }, [active, workspaceId, route.channelId, route.entityId, route.accountId, route.folder, route.editCommand, searchTerm, unread, unprocessed, revision, attempt]);
}
