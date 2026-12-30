import { useAsyncQuery } from '../../hooks/useAsyncQuery';
import { useIpcEvent } from '../../hooks/useIpcEvent';
import { randomUuid } from '../../../../shared/randomUuid';
import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  AgentSkillInfo,
  WorkspaceFileEntry
} from '../../../../shared/types';
import type { ChatSurfaceKind, ChatEngineSlashCommand } from '../../../../shared/chatSurface';
import {
  buildSlashItems,
  COMPOSER_COMMAND_GROUPS,
  composerCommandGroup,
  findTrigger,
  HARNESS_COMMAND,
  type MenuKind,
  type SlashItem
} from './composerHelpers';
import { notifyComposerError } from './composerNotice';
import type { ComposerEditableHandle, InsertTokenSpec } from '../ComposerEditable';
import { useRuntimesStore, useWorkspaceStore, useSessionsWhen } from '../../store';
import { HARNESS_CATALOG } from '../../../../shared/harnessCatalog';
import { readComposerObjectCandidates } from './readComposerObjectCandidates';
import type { ComposerObjectCandidate } from './composerObjectCandidates';
import { useOverlayDismiss } from '../../keybindings/KeybindingHost';
import { sourceRootsFor, workspaceRootLabel } from '../../../../shared/workspaceRoots';
import type { CapabilityTargetId } from '../../../../shared/capabilityManagement';
import { completeComposerPath, composerPathQuery, formatComposerPathTrigger, unquoteComposerQuery } from './composerPathQuery';
import type { ComposerSessionActionItem } from './useComposerSessionActions';

export type ComposerPathItem = WorkspaceFileEntry & { currentDirectory?: true; rootLabel?: string; rootsRevision?: number };
export interface ComposerMentionAction { id: string; label: string; description?: string; object?: ComposerObjectCandidate; disabledReason?: string }
export type ComposerMentionItem = { id: string; file: ComposerPathItem } | ComposerMentionAction;
export const COMPOSER_MENTION_FILTERS = ['all', 'file', 'session', 'tab'] as const;
export type ComposerMentionFilter = typeof COMPOSER_MENTION_FILTERS[number];
const FILE_FILTER_PREFIX = /^(文件|files?)(?:[ \t]+|$)/i;
const OBJECT_FILTER_PREFIX = /^(会话|sessions?|页签|tabs?)(?:[ \t]+|$)/i;
const HARNESS_ENGINE_TERMS = HARNESS_CATALOG.flatMap(entry =>
  [entry.id, entry.name, entry.cliRuntimeId, ...entry.commands].flatMap(term => term ? [term.toLowerCase()] : []));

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
  harnessTerms?: readonly (string | undefined)[];
  sessionItems?: readonly ComposerSessionActionItem[];
  objectReferences?: boolean;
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
  onOpenHarness,
  harnessTerms,
  sessionItems, objectReferences = true
}: Params): {
  slashItems: SlashItem[];
  mentionItems: ComposerMentionItem[];
  pathQuery: string;
  fileStatus?: string;
  fileLoading: boolean;
  highlight: Dispatch<SetStateAction<number>>;
  canCompletePath: boolean;
  completePath: (index?: number) => boolean;
  pathBack: () => void;
  mentionFilter?: ComposerMentionFilter;
  selectMentionFilter: (filter: ComposerMentionFilter) => void;
  cycleMentionFilter?: () => void;
  itemCount: number;
  menuRef: MutableRefObject<HTMLDivElement | null>;
  listId: string;
  refreshMenuFromCaret: (next: string, cursor: number) => void;
  openHarness: (from: 'trigger' | 'draft') => boolean;
  toggleArchived: () => void;
  replaceTrigger: (replacement: string | InsertTokenSpec) => void;
  insertAtCaret: (chunk: string) => void;
} {
  const { t } = useTranslation();
  const [capabilityRevision, setCapabilityRevision] = useState(0);
  const target = skillTarget ?? (surfaceKind === 'dispatch' ? 'pi-dispatcher' : 'pi-gui');
  const { workspaces } = useWorkspaceStore();
  const fileFilter = FILE_FILTER_PREFIX.exec(query);
  const objectFilter = OBJECT_FILTER_PREFIX.exec(query);
  // 仅当 @ 对象菜单实际打开时订阅 sessions，关闭态零订阅零排序。
  const objectMenuActive = menu === 'at' && !!workspaceId && !!objectReferences && !fileFilter;
  const sessions = useSessionsWhen(objectMenuActive);
  const { runtimes } = useRuntimesStore();
  const recentSessions = useMemo(
    () => (objectMenuActive ? [...sessions].sort((a, b) => (b.lastUsedAt || b.createdAt) - (a.lastUsedAt || a.createdAt)) : []),
    [objectMenuActive, sessions]
  );
  const runtimeTerms = useMemo(() => runtimes.flatMap(runtime =>
    [runtime.id.toLowerCase(), runtime.label.toLowerCase()]), [runtimes]);
  const [archiveScope, setArchiveScope] = useState<{ workspaceId: string | null; include: boolean }>({ workspaceId, include: false });
  const includeArchived = archiveScope.workspaceId === workspaceId && archiveScope.include;
  const workspace = workspaces.find(w => w.id === workspaceId);
  const revision = workspace?.rootsRevision ?? 0;
  const search = query.slice((objectFilter ?? fileFilter)?.[0].length ?? 0);
  const mentionFilter: ComposerMentionFilter = objectFilter ? (/^(会话|session)/i.test(objectFilter[1]) ? 'session' : 'tab') : fileFilter ? 'file' : 'all';
  const pathQuery = objectFilter ? '' : composerPathQuery(search);
  const asFileQuery = (trigger: string): string => fileFilter ? `@${fileFilter[1]} ${trigger.slice(1)}` : trigger;
  const [pathBinding, setPathBinding] = useState<{ scope: string; prefix: string; rootId: string; directory: boolean } | null>(null);
  const bindingScope = JSON.stringify([workspaceId, revision, triggerStart]);
  const bound = pathBinding?.scope === bindingScope && menu === 'at' &&
    (pathBinding.directory ? pathQuery.startsWith(pathBinding.prefix) : pathQuery === pathBinding.prefix) ? pathBinding : null;
  if (pathBinding && !bound) setPathBinding(null);
  const scope = JSON.stringify([bindingScope, bound?.rootId, query]);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const lastTriggerPosition = useRef<{ text: string; cursor: number } | null>(null);
  const explicitSelection = useRef<{ scope: string; identity: string } | null>(null);
  const harnessAvailable = !!onOpenHarness;
  const harnessQuery = unquoteComposerQuery(search).trim().toLowerCase();
  const harnessAliases = ['harness', t('委派', { lng: 'zh-CN' }), t('委派').toLowerCase()];
  const matchesHarnessTerm = (term: string): boolean => term.startsWith(harnessQuery) ||
    term.length >= 4 && harnessQuery.startsWith(`${term}-`);
  const rankHarness = menu === 'at' && harnessAvailable && mentionFilter === 'all' && !pathQuery.includes('/') && (
    harnessAliases.some(alias => alias.startsWith(harnessQuery)) || (harnessQuery.length >= 2 &&
      (HARNESS_ENGINE_TERMS.some(matchesHarnessTerm) || runtimeTerms.some(matchesHarnessTerm) ||
        harnessTerms?.some(term => term && matchesHarnessTerm(term.toLowerCase())))));
  const objectItems = menu === 'at' && workspaceId && objectReferences && !fileFilter
    ? readComposerObjectCandidates({ workspaceId, sessions: recentSessions, canReadSessions: true, canReadTabs: true, includeArchived },
      unquoteComposerQuery(search)).filter(item => !objectFilter || (mentionFilter === 'session' ? item.kind === 'session' : item.kind !== 'session' || item.openSessionTab)) : [];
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

  const fileMenu = menu === 'at' && !objectFilter;
  const fileQuery = useAsyncQuery(workspaceId && fileMenu ? [scope, t] : null, signal => new Promise<{
    scope: string; files: WorkspaceFileEntry[]; directory?: WorkspaceFileEntry; status?: string
  }>((resolve, reject) => {
    const listFiles = window.api?.workspaces?.listFiles;
    if (typeof listFiles !== 'function') { reject(new Error(t('文件列表 API 未就绪，请完全重启应用'))); return; }
    const requestId = randomUuid();
    let started = false;
    const timer = window.setTimeout(() => {
      started = true;
      const request = bound ? listFiles(workspaceId!, pathQuery, requestId, { rootId: bound.rootId })
        : listFiles(workspaceId!, pathQuery, requestId);
      void request.then(result => {
        if (result.cancelled || result.rootsRevision !== undefined && result.rootsRevision !== revision) { resolve({ scope, files: [] }); return; }
        const failures = result.roots?.filter(root => root.error || root.timedOut).map(status => {
          const root = workspace && sourceRootsFor(workspace).find(root => root.id === status.rootId);
          return root ? `${workspaceRootLabel(root)} (${root.path})` : status.rootId;
        }).join(', ');
        const status = result.error || (failures ? t('部分文件夹搜索失败：{{folders}}', { folders: failures })
          : result.truncated ? t('搜索结果已截断，请缩小范围') : undefined);
        resolve({ scope, files: result.files ?? [], directory: result.directory, status });
      }).catch(reject).finally(() => signal.removeEventListener('abort', abort));
    }, pathQuery.endsWith('/') ? 0 : 80);
    const abort = (): void => {
      window.clearTimeout(timer);
      if (started) void window.api.fs.cancelQuery(workspaceId!, requestId).catch(err => console.warn('[composer] cancel file query failed', err));
      reject(new DOMException('Query cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
  }));
  const currentFiles = fileMenu && !fileQuery.loading && !fileQuery.error && fileQuery.data?.scope === scope ? fileQuery.data : undefined;
  const fileStatus = currentFiles?.status ?? (!fileQuery.loading && fileQuery.error
    ? t('搜索文件失败：{{message}}', { message: fileQuery.error instanceof Error ? fileQuery.error.message : String(fileQuery.error) }) : undefined);

  const workflowQuery = useAsyncQuery(workspaceId && menu === 'slash' && surfaceKind === 'dispatch' ? [workspaceId] : null, async () => {
    const overview = window.api?.workflow?.overview;
    if (typeof overview !== 'function') return { workspaceId, items: [] };
    const result = await overview(workspaceId!);
    return { workspaceId, items: (result?.workflows ?? []).filter(w => !w.errors?.length)
      .map(w => ({ name: w.name, ...(w.description ? { description: w.description } : {}) })) };
  });
  const workflows = !workflowQuery.loading && !workflowQuery.error && workflowQuery.data?.workspaceId === workspaceId ? workflowQuery.data.items : [];

  const slashItems: SlashItem[] = useMemo(
    () => menu === 'slash' ? [
      ...(triggerStart === 0 ? sessionItems ?? [] : []).filter(item => !query ||
        item.label.toLowerCase().includes(query.toLowerCase()) || item.description.includes(query))
        .map(item => ({ ...item, id: 'session:' + item.id, sessionAction: item.id })),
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
        false,
        requestRecordingAvailable,
        sessionItems
      ).filter(item => !(harnessAvailable && item.label.toLowerCase() === HARNESS_COMMAND) &&
        (!cliInput || item.action === 'quickInput' || item.id.startsWith('skill:')))]
      .sort((a, b) => COMPOSER_COMMAND_GROUPS.indexOf(composerCommandGroup(a)) - COMPOSER_COMMAND_GROUPS.indexOf(composerCommandGroup(b))) : [],
    [menu, query, skills, surfaceKind, t, engineSlashCommands, onCompact, workflows, cliInput, harnessAvailable, extensionSkills, requestRecordingAvailable, sessionItems, triggerStart]
  );

  let roots: ReturnType<typeof sourceRootsFor> = [];
  try { if (workspace) roots = sourceRootsFor(workspace); } catch { /* 坏配置不提供引用候选 */ }
  const openFileItems: ComposerPathItem[] = objectItems.flatMap(item => {
    if (!item.file) return [];
    const root = roots.find(r => r.id === item.file!.fileRef.rootId);
    if (!root) return [];
    return [{ path: item.file.fileRef.relativePath, fileRef: item.file.fileRef, isDirectory: item.file.directory,
      absolutePath: root.path.replace(/[\\/]$/, '') + '/' + item.file.fileRef.relativePath }];
  });
  const scopedFiles: ComposerPathItem[] = [...(mentionFilter === 'tab' || mentionFilter === 'all' && !pathQuery.includes('/') ? openFileItems : []), ...(currentFiles ? [
    ...(currentFiles.directory ? [{ ...currentFiles.directory, currentDirectory: true as const }] : []),
    ...currentFiles.files
  ] : [])];
  const seenFiles = new Set<string>();
  const atItems = scopedFiles.flatMap(file => {
    const key = JSON.stringify([file.fileRef?.rootId, file.path, !!file.currentDirectory]);
    if (seenFiles.has(key)) return [];
    seenFiles.add(key);
    if (!file.fileRef) return roots.length <= 1 ? [file] : []; // 旧单根/测试调用兼容，多根不猜身份。
    const root = roots.find(r => r.id === file.fileRef!.rootId);
    if (!root || file.fileRef.workspaceId !== workspaceId) return [];
    const rootLabel = workspaceRootLabel(root);
    return [{ ...file, rootsRevision: revision, rootLabel: roots.length > 1 ? rootLabel : undefined,
      displayPath: roots.length > 1 ? rootLabel + '/' + file.path : file.path }];
  }).slice(0, query ? 41 : 8);

  const mentionItems: ComposerMentionItem[] = [
    ...(rankHarness ? [{ id: 'harness', label: t('选择 Harness…'), description: t('委派') }] : []),
    ...atItems.map(file => ({ id: JSON.stringify([file.fileRef?.rootId, file.path, file.currentDirectory]), file })),
    ...objectItems.filter(item => item.kind !== 'file').slice(0, query ? 40 : 8)
      .map(object => ({ id: object.id, label: object.label, description: object.secondary, disabledReason: object.disabledReason, object })),
    ...(objectReferences && mentionFilter === 'session' ? [{ id: 'include-archived', label: t(includeArchived ? '不含归档会话' : '包含归档会话') }] : [])
  ];

  const itemCount = menu === 'slash' ? slashItems.length : menu === 'at' ? mentionItems.length : 0;
  const identities = mentionItems.map(item => item.id);
  if (menu !== 'at') explicitSelection.current = null;
  const preserved = explicitSelection.current?.scope === scope ? identities.indexOf(explicitSelection.current.identity) : -1;

  if (!menuQueryChanged && preserved >= 0 && activeIdx !== preserved) setActiveIdx(preserved);
  else if (!menuQueryChanged && activeIdx > Math.max(0, itemCount - 1)) setActiveIdx(Math.max(0, itemCount - 1));

  const highlight: Dispatch<SetStateAction<number>> = change => {
    if (menu !== 'at') { setActiveIdx(change); return; }
    setActiveIdx(previous => {
      const index = typeof change === 'function' ? change(previous) : change;
      explicitSelection.current = identities[index] ? { scope, identity: identities[index] } : null;
      return index;
    });
  };

  const completePath = (index?: number): boolean => {
    const ed = editableRef.current;
    if (!ed || menu !== 'at') return false;
    const cursor = ed.getCaret();
    const hit = findTrigger(ed.getText(), cursor);
    if (hit?.kind !== 'at' || hit.query !== query || hit.start !== triggerStart) return false;
    const chosenIndex = index ?? (explicitSelection.current?.scope === scope ? activeIdx : undefined);
    const item = chosenIndex === undefined ? undefined : mentionItems[chosenIndex];
    const chosen = item && 'file' in item ? item.file : undefined;
    const result = completeComposerPath(pathQuery, atItems.filter(file => !file.currentDirectory), chosen?.currentDirectory ? undefined : chosen);
    if (!result) return atItems.length > 0;
    const file = result.file;
    if (file?.fileRef) {
      setPathBinding({ scope: bindingScope, prefix: composerPathQuery(result.text.slice(1)),
        rootId: file.fileRef.rootId, directory: !!file.isDirectory });
    }
    explicitSelection.current = null;
    ed.replaceRange(hit.start, cursor, asFileQuery(result.text));
    return true;
  };

  const pathBack = (): void => {
    const ed = editableRef.current;
    const folder = pathQuery.slice(0, pathQuery.lastIndexOf('/') + 1);
    if (!ed || menu !== 'at' || !folder) return;
    const cursor = ed.getCaret();
    const hit = findTrigger(ed.getText(), cursor);
    if (hit?.kind !== 'at' || hit.start !== triggerStart || hit.query !== query) return;
    const parent = folder.slice(0, folder.lastIndexOf('/', folder.length - 2) + 1);
    const chosenRoot = bound?.rootId ?? atItems.find(item => item.currentDirectory)?.fileRef?.rootId;
    setPathBinding(parent && chosenRoot ? { scope: bindingScope, prefix: parent, rootId: chosenRoot, directory: true } : null);
    explicitSelection.current = null;
    ed.replaceRange(hit.start, cursor, asFileQuery(formatComposerPathTrigger(parent, !!parent)));
  };

  const selectMentionFilter = (filter: ComposerMentionFilter): void => {
    const ed = editableRef.current;
    if (!ed || menu !== 'at' || filter === mentionFilter) return;
    const cursor = ed.getCaret();
    const hit = findTrigger(ed.getText(), cursor);
    if (hit?.kind !== 'at' || hit.start !== triggerStart || hit.query !== query) return;
    setPathBinding(null);
    explicitSelection.current = null;
    const needsQuotes = filter === 'all' && !search.startsWith('"') && (/\s/.test(search) || FILE_FILTER_PREFIX.test(search) || OBJECT_FILTER_PREFIX.test(search));
    const nextSearch = needsQuotes ? `"${search.replace(/"/g, '\\"')}"` : search;
    // Keep the draft's existing filter syntax across UI languages.
    const prefix = { all: '', file: t('文件', { lng: 'zh-CN' }), session: t('会话', { lng: 'zh-CN' }), tab: t('页签', { lng: 'zh-CN' }) }[filter];
    ed.replaceRange(hit.start, cursor, `@${prefix ? prefix + ' ' : ''}${nextSearch}`);
  };

  const openHarness = (from: 'trigger' | 'draft'): boolean => {
    const ed = editableRef.current;
    if (!ed || !onOpenHarness) return false;
    const text = ed.getText();
    const end = from === 'draft' ? text.trimEnd().length : ed.getCaret();
    const hit = from === 'draft'
      ? text.trim().toLowerCase() === HARNESS_COMMAND ? { start: text.indexOf('/'), kind: 'slash' as const } : null
      : findTrigger(text, end);
    if (!hit || hit.kind !== (from === 'draft' ? 'slash' : 'at') || (text[end] && !/\s/.test(text[end]))) return false;
    const command = text.slice(hit.start, end);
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
    mentionItems,
    pathQuery,
    fileStatus: fileMenu ? fileStatus : undefined,
    fileLoading: fileMenu && fileQuery.loading,
    highlight,
    canCompletePath: fileMenu && atItems.some(file => !file.currentDirectory),
    completePath,
    pathBack,
    mentionFilter: menu === 'at' && objectReferences ? mentionFilter : undefined,
    selectMentionFilter,
    cycleMentionFilter: menu === 'at' && objectReferences ? () => {
      selectMentionFilter(COMPOSER_MENTION_FILTERS[(COMPOSER_MENTION_FILTERS.indexOf(mentionFilter) + 1) % COMPOSER_MENTION_FILTERS.length]);
    } : undefined,
    itemCount,
    menuRef,
    listId,
    refreshMenuFromCaret,
    openHarness,
    toggleArchived: () => setArchiveScope({ workspaceId, include: !includeArchived }),
    replaceTrigger,
    insertAtCaret
  };
}
