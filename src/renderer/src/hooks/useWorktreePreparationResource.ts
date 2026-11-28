import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { preparationCommands, repositoryPreparations, repositoryExclusions, type WorktreePreparationSnapshot,
  type WorktreeRepoPreparation, type WorktreeRepoExclusion } from '../../../shared/worktreePreparation';
import { workspaceRepositoryChoices, type WorkspaceRepositoryChoice } from '../../../shared/worktreeSelection';
import { useScopedState } from './useScopedState';

/** Own lazy preparation-configuration and repository reads, editable snapshots, and scoped saves. */
export function useWorktreePreparationResource(workspaceId: string, active: boolean, busy?: boolean) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useScopedState([workspaceId, active], false);
  const [snapshot, setSnapshot] = useScopedState<WorktreePreparationSnapshot | undefined>([workspaceId, active], undefined);
  const [commands, setCommands] = useScopedState<string[]>([workspaceId, active], () => []);
  const [recipes, setRecipes] = useScopedState<WorktreeRepoPreparation[]>([workspaceId, active], () => []);
  const [exclusions, setExclusions] = useScopedState<WorktreeRepoExclusion[]>([workspaceId, active], () => []);
  const [exclusionSelection, setExclusionSelection] = useScopedState([workspaceId, active], '');
  const [choices, setChoices] = useScopedState<WorkspaceRepositoryChoice[]>([workspaceId, active], () => []);
  const [selection, setSelection] = useScopedState([workspaceId, active], '');
  const [loading, setLoading] = useScopedState([workspaceId, active], false);
  const [saving, setSaving] = useScopedState([workspaceId, active], false);
  const [refreshing, setRefreshing] = useScopedState([workspaceId, active], false);
  const [error, setError] = useScopedState([workspaceId, active], '');
  const [warning, setWarning] = useScopedState([workspaceId, active], '');
  const [notice, setNotice] = useScopedState([workspaceId, active], '');
  const [reload, setReload] = useState(0);
  const epoch = useRef(0);
  const loadedRequest = useRef<{ workspaceId: string; reload: number } | undefined>(undefined);
  const operation = useRef(false);
  const currentScope = useRef({ workspaceId, active });
  currentScope.current = { workspaceId, active };

  const identity = JSON.stringify([workspaceId, active]);
  const previousIdentity = useRef(identity);
  if (previousIdentity.current !== identity) {
    previousIdentity.current = identity;
    epoch.current++;
    loadedRequest.current = undefined;
    operation.current = false;
  }

  useEffect(() => {
    if (!active || !expanded) return;
    if (loadedRequest.current?.workspaceId === workspaceId && loadedRequest.current.reload === reload) return;
    const ticket = ++epoch.current;
    let cancelled = false;
    setLoading(true); setError(''); setWarning(''); setNotice('');
    const valid = (): boolean => !cancelled && ticket === epoch.current
      && currentScope.current.active && currentScope.current.workspaceId === workspaceId;
    void (async () => {
      const [config, repositories] = await Promise.allSettled([
        window.api.workspaces.getWorktreePreparation(workspaceId), window.api.git.listRepoLocations(false, workspaceId)
      ]);
      if (!valid()) return;
      if (config.status === 'rejected') {
        setSnapshot(undefined); setError(String(config.reason?.message ?? config.reason)); return;
      }
      const next = config.value;
      if (next.workspaceId !== workspaceId) { setSnapshot(undefined); setError(t('工作区源文件夹已变化，请刷新仓库。')); return; }
      loadedRequest.current = { workspaceId, reload };
      setSnapshot(next); setCommands([...next.commands]); setRecipes(next.recipes.map(recipe => ({ ...recipe, commands: [...recipe.commands] })));
      setExclusions(repositoryExclusions(next.exclusions ?? [])); setExclusionSelection('');
      setSelection(''); setChoices([]);
      if (repositories.status === 'rejected') { setWarning(String(repositories.reason?.message ?? repositories.reason)); return; }
      if (repositories.value.workspaceId !== workspaceId || repositories.value.rootsRevision !== next.rootsRevision) {
        setWarning(t('工作区源文件夹已变化，请刷新仓库。')); return;
      }
      setChoices(workspaceRepositoryChoices(next.workspace, repositories.value.repos));
      if (repositories.value.issueCount) setWarning(t('仓库扫描未完成（{{n}} 处）', { n: repositories.value.issueCount }));
    })().catch(reason => { if (valid()) setError(String(reason?.message ?? reason)); })
      .finally(() => { if (valid()) setLoading(false); });
    return () => {
      cancelled = true;
      if (ticket === epoch.current) setLoading(false);
    };
  }, [workspaceId, active, expanded, reload, t]);

  const scoped = snapshot?.workspaceId === workspaceId && active;
  const locked = !!busy || !active || loading || saving || refreshing;
  const edit = (update: () => void): void => { update(); setNotice(''); };
  const save = async (): Promise<void> => {
    if (locked || !scoped || !snapshot || operation.current) return;
    const ticket = epoch.current;
    const valid = (): boolean => ticket === epoch.current && currentScope.current.active && currentScope.current.workspaceId === workspaceId;
    try {
      const validatedCommands = preparationCommands(commands), validatedRecipes = repositoryPreparations(recipes);
      operation.current = true; setSaving(true); setError(''); setNotice('');
      const result = await window.api.workspaces.saveWorktreePreparation({ workspaceId, rootsRevision: snapshot.rootsRevision,
        controlKey: snapshot.controlKey, sourceKeys: snapshot.sourceKeys, configVersion: snapshot.configVersion,
        commands: validatedCommands, recipes: validatedRecipes, exclusions: repositoryExclusions(exclusions) });
      if (!valid()) return;
      setSnapshot(result); setNotice(t('准备命令已保存，创建隔离任务时执行。'));
    } catch (reason) {
      if (valid()) setError(t('准备命令未保存：{{error}}', { error: String((reason as Error)?.message ?? reason) }));
    } finally { if (valid()) { operation.current = false; setSaving(false); } }
  };

  const refreshRepositories = async (): Promise<void> => {
    if (locked || !scoped || !snapshot || operation.current) return;
    operation.current = true; setRefreshing(true);
    const ticket = epoch.current;
    const valid = (): boolean => ticket === epoch.current && currentScope.current.active && currentScope.current.workspaceId === workspaceId;
    try {
      const result = await window.api.git.listRepoLocations(true, workspaceId);
      if (!valid()) return;
      if (result.workspaceId !== workspaceId || result.rootsRevision !== snapshot.rootsRevision) throw new Error(t('工作区源文件夹已变化，请刷新仓库。'));
      setChoices(workspaceRepositoryChoices(snapshot.workspace, result.repos)); setSelection(''); setExclusionSelection('');
      setWarning(result.issueCount ? t('仓库扫描未完成（{{n}} 处）', { n: result.issueCount }) : '');
    } catch (reason) { if (valid()) setWarning(String((reason as Error)?.message ?? reason)); }
    finally { if (valid()) { operation.current = false; setRefreshing(false); } }
  };

  return { expanded, setExpanded, snapshot, commands, setCommands, recipes, setRecipes, exclusions, setExclusions,
    exclusionSelection, setExclusionSelection, choices, selection, setSelection, loading, saving, error, warning, notice,
    reload, setReload, scoped, locked, edit, save, refreshRepositories };
}
