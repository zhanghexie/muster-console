import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SkillManagementSnapshot, CapabilityScope } from '../../../shared/capabilityManagement';
import type { McpManagementInventory } from '../../../shared/mcpManagement';
import { useIpcEvent } from './useIpcEvent';
import { useScopedState } from './useScopedState';
import { useDomEvent } from './useDomEvent';

type Kind = 'skills' | 'mcp';
/** Own the two capability inventories, their scoped requests and coalesced change events. */
export function useCapabilityInventory(scopeKey: string, scope: CapabilityScope, workspaceId: string, active: boolean, page: string) {
  const { t } = useTranslation();
  const [skills, setSkills] = useScopedState<SkillManagementSnapshot | null>([scopeKey, workspaceId], null);
  const [mcp, setMcp] = useScopedState<McpManagementInventory | null>([scopeKey, workspaceId], null);
  const [loading, setLoading] = useScopedState([scopeKey, workspaceId], true);
  const [error, setError] = useScopedState([scopeKey, workspaceId], '');
  const scopeRef = useRef(scopeKey); scopeRef.current = scopeKey;
  const activeRef = useRef(active); activeRef.current = active;
  const pageRef = useRef(page); pageRef.current = page;
  const sequence = useRef(0), requestGeneration = useRef({ skills: 0, mcp: 0 });
  const mounted = useRef(false), initialLoaded = useRef(false);
  const pending = useRef(new Set<Kind>()), timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = useCallback(async (kinds: Kind[] = ['skills', 'mcp'], showLoading = true): Promise<void> => {
    const version = sequence.current, requestedPage = pageRef.current;
    const wantSkills = kinds.includes('skills'), wantMcp = kinds.includes('mcp');
    const request = { skills: wantSkills ? ++requestGeneration.current.skills : 0, mcp: wantMcp ? ++requestGeneration.current.mcp : 0 };
    if (showLoading) setLoading(true);
    const result = await Promise.allSettled([
      wantSkills ? window.api.capabilityManagement.skillsList(scope) : Promise.resolve(undefined),
      wantMcp ? window.api.capabilityManagement.mcpList(scope.kind === 'project' ? workspaceId : undefined) : Promise.resolve(undefined)
    ]);
    if (!mounted.current || version !== sequence.current || scopeRef.current !== scopeKey) return;
    const failures: string[] = [];
    if (wantSkills && request.skills === requestGeneration.current.skills) {
      if (result[0].status === 'fulfilled' && result[0].value) setSkills(result[0].value);
      else failures.push(String(result[0].status === 'rejected' ? result[0].reason : t('技能清单返回无效数据')));
    }
    if (wantMcp && request.mcp === requestGeneration.current.mcp) {
      if (result[1].status === 'fulfilled' && result[1].value) setMcp(result[1].value);
      else failures.push(String(result[1].status === 'rejected' ? result[1].reason : t('MCP 清单返回无效数据')));
    }
    if (failures.length && requestedPage === pageRef.current) setError(failures.join('\n'));
    if (showLoading) { initialLoaded.current = true; setLoading(false); }
  }, [scopeKey, workspaceId, t]);
  const flush = useCallback(() => {
    timer.current = null;
    if (!activeRef.current || !pending.current.size) return;
    const kinds = [...pending.current]; pending.current.clear();
    void refresh(kinds, !initialLoaded.current);
  }, [refresh]);
  const enqueue = (kinds: Kind[]): void => {
    kinds.forEach(kind => pending.current.add(kind));
    if (activeRef.current && timer.current === null) timer.current = setTimeout(flush, 0);
  };
  useIpcEvent('capabilityManagement:changed', event => enqueue(event?.kind === 'skills' || event?.kind === 'mcp' ? [event.kind] : ['skills', 'mcp']));
  useIpcEvent('runtimes:changed', () => enqueue(['skills', 'mcp']));
  useIpcEvent('runtimes:availabilityChanged', () => enqueue(['skills', 'mcp']));
  useDomEvent(window, 'focus', () => enqueue(['skills', 'mcp']));
  useEffect(() => {
    mounted.current = true; sequence.current++; initialLoaded.current = false;
    pending.current = new Set(['skills', 'mcp']); setSkills(null); setMcp(null); setError('');
    flush();
    return () => { mounted.current = false; sequence.current++; if (timer.current !== null) clearTimeout(timer.current); timer.current = null; };
  }, [flush]);
  useEffect(() => {
    if (active && initialLoaded.current) { pending.current.add('skills'); pending.current.add('mcp'); }
    if (active && pending.current.size && timer.current === null) timer.current = setTimeout(flush, 0);
    else if (!active && timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
  }, [active, flush]);
  return { skills, setSkills, mcp, setMcp, loading, error, setError, refresh, mounted, sequence, requestGeneration, scopeRef, activeRef };
}
