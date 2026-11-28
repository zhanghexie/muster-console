import { useAsyncQuery } from '../../hooks/useAsyncQuery';
import { useIpcEvent } from '../../hooks/useIpcEvent';
import { randomUuid } from '../../../../shared/randomUuid';
import { useCallback, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AgentSkillInfo,
  WorkspaceFileEntry
} from '../../../../shared/types';
import type { ChatSurfaceKind, ChatEngineSlashCommand } from '../../../../shared/chatSurface';
import {
  buildSlashItems,
  findTrigger,
  HARNESS_COMMAND,
  type MenuKind,
  type SlashItem
} from './composerHelpers';
import { notifyComposerError } from './composerNotice';
import type { ComposerEditableHandle, InsertTokenSpec } from '../ComposerEditable';
import { useWorkspaceStore } from '../../store';
import { useOverlayDismiss } from '../../keybindings/KeybindingHost';
import { sourceRootsFor, workspaceRootLabel } from '../../../../shared/workspaceRoots';
import type { CapabilityTargetId } from '../../../../shared/capabilityManagement';

interface Params {
  workspaceId: string | null;
  menu: MenuKind;
  setMenu: (menu: MenuKind) => void;
  query: string;
  setQuery: Dispatch<SetStateAction<string>>;
  triggerStart: number;
  setTriggerStart: Dispatch<SetStateAction<number>>;
  activeIdx: number;
  setActiveIdx: Dispatch<SetStateAction<number>>;
  surfaceKind: ChatSurfaceKind;
  skillTarget?: CapabilityTargetId;
  /** CLI 只展示技能和工作台输入命令；其余斜杠命令交给 CLI 自身。 */
  cliInput?: boolean;
  rootId?: string;
  extensionSkills?: readonly string[];
  sessionId?: string;
  engineSlashCommands?: ReadonlyArray<ChatEngineSlashCommand>;
  onCompact?: import('./composerTypes').Props['onCompact'];
  requestRecordingAvailable?: boolean;
  editableRef: MutableRefObject<ComposerEditableHandle | null>;
  onOpenHarness?: (start: number, text: string) => boolean;
}

/** /、@ 触发词菜单：触发解析（findTrigger）后的候选数据面——本地命令清单、
 *  技能（agent.listSkills）、工作区文件（workspaces.listFiles，80ms 防抖）与
 *  ACP 引擎命令，加上选中态与滚跟；replaceTrigger/insertAtCaret 供选中后写入。 */
export function useComposerSlashMenu({
  workspaceId,
  menu,
  setMenu,
  query,
  setQuery,
  triggerStart,
  setTriggerStart,
  activeIdx,
  setActiveIdx,
  surfaceKind,
  skillTarget,
  cliInput = false, rootId, extensionSkills,
  sessionId,
  engineSlashCommands,
  onCompact,
  requestRecordingAvailable,
  editableRef,
  onOpenHarness
}: Params): {
  slashItems: SlashItem[];
  atItems: WorkspaceFileEntry[];
  items: SlashItem[] | WorkspaceFileEntry[];
  itemCount: number;
  menuRef: MutableRefObject<HTMLDivElement | null>;
  refreshMenuFromCaret: (next: string, cursor: number) => void;
  openHarness: (from: 'trigger' | 'draft') => boolean;
  replaceTrigger: (replacement: string | InsertTokenSpec) => void;
  insertAtCaret: (chunk: string) => void;
} {
  const { t } = useTranslation();
  const [capabilityRevision, setCapabilityRevision] = useState(0);
  const target = skillTarget ?? (surfaceKind === 'dispatch' ? 'pi-dispatcher' : 'pi-gui');
  const { workspaces } = useWorkspaceStore();
  const workspace = workspaces.find(w => w.id === workspaceId);
  const revision = workspace?.rootsRevision ?? 0;
  const scope = JSON.stringify([workspaceId, revision, query]);
  const menuRef = useRef<HTMLDivElement>(null);
  const lastTriggerPosition = useRef<{ text: string; cursor: number } | null>(null);
  const harnessAvailable = !!onOpenHarness;
  useOverlayDismiss(menu !== null, () => setMenu(null));

  const refreshMenuFromCaret = useCallback(
    (next: string, cursor: number) => {
      const last = lastTriggerPosition.current;
      // keyup/click also report the caret without moving it. Preserve a dismissed
      // menu until the text or caret actually changes (notably after Escape).
      if (last?.text === next && last.cursor === cursor) return;
      lastTriggerPosition.current = { text: next, cursor };
      const hit = findTrigger(next, cursor);
      if (!hit) {
        setMenu(null);
        setQuery('');
        return;
      }
      setMenu(hit.kind);
      setQuery(hit.query);
      setTriggerStart(hit.start);
    },
    // setMenu/setQuery/setTriggerStart 均为 useState setter（稳定引用），与原实现 deps [] 一致
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const [previousMenuQuery, setPreviousMenuQuery] = useState({ menu, query });
  const menuQueryChanged = previousMenuQuery.menu !== menu || previousMenuQuery.query !== query;
  if (menuQueryChanged) {
    setPreviousMenuQuery({ menu, query });
    if (activeIdx !== 0) setActiveIdx(0);
  }

  useIpcEvent('capabilityManagement:changed', payload => {
    if (payload?.kind === 'skills') setCapabilityRevision(revision => revision + 1);
  });

  const skillsKey = JSON.stringify([workspaceId, revision, target, capabilityRevision, sessionId, rootId]);
  const skillsQuery = useAsyncQuery(workspaceId && menu === 'slash' ? [skillsKey, t] : null, async () => {
    const listSkills = window.api?.agent?.listSkills;
    if (typeof listSkills !== 'function') throw new Error(t('技能列表 API 未就绪，请完全重启应用（勿只靠热更新）'));
    const r = await (rootId ? listSkills(workspaceId!, target, undefined, rootId) : sessionId ? listSkills(workspaceId!, target, sessionId) : listSkills(workspaceId!, target));
    if (r.error) throw new Error(r.error);
    return { key: skillsKey, items: r.skills ?? [] };
  }, err => notifyComposerError(t('加载技能失败：{{message}}', { message: err instanceof Error ? err.message : String(err) })));
  const skills: AgentSkillInfo[] = !skillsQuery.loading && skillsQuery.data?.key === skillsKey && !skillsQuery.error ? skillsQuery.data.items : [];

  const fileQuery = useAsyncQuery(workspaceId && menu === 'at' ? [scope, t] : null, signal => new Promise<{ scope: string; files: WorkspaceFileEntry[] }>((resolve, reject) => {
    const listFiles = window.api?.workspaces?.listFiles;
    if (typeof listFiles !== 'function') { reject(new Error(t('文件列表 API 未就绪，请完全重启应用'))); return; }
    const requestId = randomUuid();
    const timer = window.setTimeout(() => {
      void listFiles(workspaceId!, query, requestId).then(result => {
        if (result.cancelled || result.rootsRevision !== undefined && result.rootsRevision !== revision) { resolve({ scope, files: [] }); return; }
        const failures = result.roots?.filter(root => root.error || root.timedOut).map(status => {
          const root = workspace && sourceRootsFor(workspace).find(root => root.id === status.rootId);
          return root ? `${workspaceRootLabel(root)} (${root.path})` : status.rootId;
        }).join(', ');
        if (!signal.aborted) {
          if (result.error) notifyComposerError(result.error);
          else if (failures) notifyComposerError(t('部分文件夹搜索失败：{{folders}}', { folders: failures }));
          else if (result.truncated) notifyComposerError(t('搜索结果已截断，请缩小范围'));
        }
        resolve({ scope, files: result.files ?? [] });
      }).catch(reject);
    }, 80);
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer);
      void window.api.fs.cancelQuery(workspaceId!, requestId).catch(err => console.warn('[composer] cancel file query failed', err));
      reject(new DOMException('Query cancelled', 'AbortError'));
    }, { once: true });
  }), err => notifyComposerError(t('搜索文件失败：{{message}}', { message: err instanceof Error ? err.message : String(err) })));
  const files = !fileQuery.loading && !fileQuery.error && fileQuery.data?.scope === scope ? fileQuery.data.files : [];
  const filesScope = fileQuery.data?.scope;

  const workflowQuery = useAsyncQuery(workspaceId && menu === 'slash' && surfaceKind === 'dispatch' ? [workspaceId] : null, async () => {
    const overview = window.api?.workflow?.overview;
    if (typeof overview !== 'function') return { workspaceId, items: [] };
    const result = await overview(workspaceId!);
    return { workspaceId, items: (result?.workflows ?? []).filter(w => !w.errors?.length)
      .map(w => ({ name: w.name, ...(w.description ? { description: w.description } : {}) })) };
  });
  const workflows = !workflowQuery.loading && !workflowQuery.error && workflowQuery.data?.workspaceId === workspaceId ? workflowQuery.data.items : [];

  const slashItems: SlashItem[] = useMemo(
    () => [
      ...(extensionSkills ?? []).filter(name => name.toLowerCase().includes(query.toLowerCase().replace(/^skill:/, '')))
        .map(name => ({ id: 'extension:' + name, label: '/skill:' + name, description: t('扩展'), insert: '/' + name + ' ' })),
      ...buildSlashItems(
        skills,
        query,
        surfaceKind === 'gui-session',
        engineSlashCommands,
        !!onCompact,
        t,
        surfaceKind === 'dispatch' ? workflows : [],
        harnessAvailable,
        requestRecordingAvailable
      ).filter(item => !cliInput || item.action === 'quickInput' || item.action === 'harness' || item.id.startsWith('skill:'))],
    [query, skills, surfaceKind, t, engineSlashCommands, onCompact, workflows, cliInput, harnessAvailable, extensionSkills, requestRecordingAvailable]
  );

  let roots: ReturnType<typeof sourceRootsFor> = [];
  try { if (workspace) roots = sourceRootsFor(workspace); } catch { /* 坏配置不提供引用候选 */ }
  const atItems = filesScope === scope ? files.flatMap(file => {
    if (!file.fileRef) return roots.length <= 1 ? [file] : []; // 旧单根/测试调用兼容，多根不猜身份。
    const root = roots.find(r => r.id === file.fileRef!.rootId);
    if (!root || file.fileRef.workspaceId !== workspaceId) return [];
    return [{ ...file, displayPath: roots.length > 1 ? `${workspaceRootLabel(root)}/${file.path}` : file.path }];
  }) : [];

  const items = menu === 'slash' ? slashItems : menu === 'at' ? atItems : [];
  const itemCount = items.length;

  if (!menuQueryChanged && activeIdx > Math.max(0, itemCount - 1)) setActiveIdx(Math.max(0, itemCount - 1));

  const openHarness = (from: 'trigger' | 'draft'): boolean => {
    const ed = editableRef.current;
    if (!ed || !onOpenHarness) return false;
    const text = ed.getText();
    const end = from === 'draft' ? text.trimEnd().length : ed.getCaret();
    const hit = findTrigger(text, end);
    if (hit?.kind !== 'slash' || (text[end] && !/\s/.test(text[end]))) return false;
    const command = text.slice(hit.start, end);
    if (from === 'draft' && text.trim().toLowerCase() !== HARNESS_COMMAND) return false;
    if (!onOpenHarness(hit.start, command)) return false;
    lastTriggerPosition.current = { text, cursor: ed.getCaret() };
    setMenu(null);
    setQuery('');
    return true;
  };

  /** 用 replacement 顶掉当前触发段（触发符起至光标）；token 则插成原子胶囊 */
  const replaceTrigger = (replacement: string | InsertTokenSpec): void => {
    const ed = editableRef.current;
    if (!ed) return;
    const cursor = ed.getCaret();
    const hit = findTrigger(ed.getText(), cursor);
    const start = hit?.start ?? triggerStart;
    ed.replaceRange(start, cursor, replacement);
    setMenu(null);
    setQuery('');
  };

  const insertAtCaret = (chunk: string): void => {
    if (!chunk) return;
    const ed = editableRef.current;
    if (!ed) return;
    ed.focus();
    ed.insertText(chunk);
  };

  return {
    slashItems,
    atItems,
    items,
    itemCount,
    menuRef,
    refreshMenuFromCaret,
    openHarness,
    replaceTrigger,
    insertAtCaret
  };
}
