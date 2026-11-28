import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, MutableRefObject, SetStateAction } from 'react';
import { usePresence, MOTION } from '../motion';
import { useDismissOnOutsideClick } from '../../hooks/useDismissOnOutsideClick';
import { useOverlayDismiss } from '../../keybindings/KeybindingHost';
import {
  filterQuickPhrases,
  parseQuickPhrases,
  serializeQuickPhrases,
  upsertQuickPhrase,
  type QuickPhrase
} from '../../../../shared/composerTools';
import { PHRASES_STORE_KEY, type MenuKind } from './composerHelpers';
import type { ComposerEditableHandle } from '../ComposerEditable';

let phraseSnapshot: QuickPhrase[] | undefined;
const phraseListeners = new Set<() => void>();
function getPhraseSnapshot(): QuickPhrase[] {
  if (!phraseSnapshot) {
    let raw: string | null = null;
    try { raw = localStorage.getItem(PHRASES_STORE_KEY); } catch { /* unavailable */ }
    phraseSnapshot = parseQuickPhrases(raw);
  }
  return phraseSnapshot;
}
function receivePhrases(event: StorageEvent): void {
  if (event.storageArea !== window.localStorage || (event.key !== PHRASES_STORE_KEY && event.key !== null)) return;
  const next = parseQuickPhrases(event.key === null ? null : event.newValue);
  if (serializeQuickPhrases(next) === serializeQuickPhrases(getPhraseSnapshot())) return;
  phraseSnapshot = next;
  phraseListeners.forEach(listener => listener());
}

function subscribePhrases(listener: () => void): () => void {
  if (phraseListeners.size === 0) window.addEventListener('storage', receivePhrases);
  phraseListeners.add(listener);
  return () => {
    phraseListeners.delete(listener);
    if (phraseListeners.size === 0) {
      window.removeEventListener('storage', receivePhrases);
      phraseSnapshot = undefined;
    }
  };
}
function setSharedPhrases(update: SetStateAction<QuickPhrase[]>): void {
  const previous = getPhraseSnapshot();
  const next = typeof update === 'function' ? update(previous) : update;
  const serialized = serializeQuickPhrases(next);
  if (serialized === serializeQuickPhrases(previous)) return;
  phraseSnapshot = next;
  try { localStorage.setItem(PHRASES_STORE_KEY, serialized); } catch { /* unavailable */ }
  phraseListeners.forEach((listener) => listener());
}

interface Params {
  /** 命令态下输入框全文即搜索词（普通态恒为 ''） */
  value: string;
  active?: boolean;
  applyValue: (next: string) => void;
  setMenu: (menu: MenuKind) => void;
  editableRef: MutableRefObject<ComposerEditableHandle | null>;
}

/** /quickInput 命令激活态：命令以 chip 形式留在输入框内，主输入框直接充当搜索框
 *  （不再有面板内搜索框），功能完成或取消后 chip 消失。快捷短语全局共用一份存储。 */
export function useQuickInputPhrases({
  value,
  applyValue,
  setMenu,
  editableRef,
  active = true
}: Params): {
  cmdMode: null | 'quickInput';
  qipOpen: boolean;
  qipPresence: ReturnType<typeof usePresence>;
  phrases: QuickPhrase[];
  setPhrases: Dispatch<SetStateAction<QuickPhrase[]>>;
  qipEdit: { id: string | null; key: string; value: string } | null;
  setQipEdit: Dispatch<SetStateAction<{ id: string | null; key: string; value: string } | null>>;
  qipFiltered: QuickPhrase[];
  qipActive: number;
  setQipActive: Dispatch<SetStateAction<number>>;
  composerRef: MutableRefObject<HTMLDivElement | null>;
  qipRef: MutableRefObject<HTMLDivElement | null>;
  qipKeyRef: MutableRefObject<HTMLInputElement | null>;
  qipValueRef: MutableRefObject<HTMLTextAreaElement | null>;
  enterCmdMode: (kind: 'quickInput') => void;
  exitCmdMode: (keepValue?: boolean) => void;
  insertPhrase: (p: QuickPhrase) => void;
  savePhrase: () => void;
  onQipKeyDown: (e: ReactKeyboardEvent) => void;
} {
  const [cmdMode, setCmdMode] = useState<null | 'quickInput'>(null);
  const phrases = useSyncExternalStore(subscribePhrases, getPhraseSnapshot);
  const setPhrases = setSharedPhrases;
  const [selection, setSelection] = useState({ query: '', index: 0 });
  /** 编辑态：id null=新增，否则改这条；null=列表模式 */
  const [qipEdit, setQipEdit] = useState<{ id: string | null; key: string; value: string } | null>(
    null
  );
  // Clear both the command state and its editor text before the hidden composer is reused.
  useLayoutEffect(() => {
    if (active || !cmdMode) return;
    setCmdMode(null);
    setQipEdit(null);
    applyValue('');
  }, [active, cmdMode, applyValue]);
  const qipOpen = active && cmdMode === 'quickInput';
  const qipPresence = usePresence(qipOpen, MOTION.menuMs);
  const composerRef = useRef<HTMLDivElement>(null);
  const qipRef = useRef<HTMLDivElement>(null);
  const qipKeyRef = useRef<HTMLInputElement>(null);
  const qipValueRef = useRef<HTMLTextAreaElement>(null);
  const outsideRefs = useMemo(() => [composerRef, qipRef], []);
  // 主输入框即搜索框：命令态下输入框全文就是过滤词（不再有面板内搜索框）
  const qipQuery = qipOpen ? value : '';
  const qipFiltered = useMemo(() => filterQuickPhrases(phrases, qipQuery), [phrases, qipQuery]);
  const qipActive = selection.query === qipQuery
    ? Math.min(selection.index, Math.max(0, qipFiltered.length - 1)) : 0;
  if (selection.query !== qipQuery || selection.index !== qipActive) {
    setSelection({ query: qipQuery, index: qipActive });
  }
  const setQipActive: Dispatch<SetStateAction<number>> = (update) => {
    setSelection((current) => {
      const index = current.query === qipQuery ? Math.min(current.index, Math.max(0, qipFiltered.length - 1)) : 0;
      return { query: qipQuery, index: typeof update === 'function' ? update(index) : update };
    });
  };

  const enterCmdMode = (kind: 'quickInput'): void => {
    if (!active) return;
    setMenu(null);
    setQipEdit(null);
    applyValue('');
    setCmdMode(kind);
    requestAnimationFrame(() => editableRef.current?.focus());
  };

  const exitCmdMode = (keepValue = false): void => {
    setCmdMode(null);
    setQipEdit(null);
    if (!keepValue) applyValue('');
    requestAnimationFrame(() => editableRef.current?.focus());
  };

  // App 的 Escape 在捕获阶段先关闭最顶层；必须让命令浮层先于背景菜单响应。
  useOverlayDismiss(qipOpen, () => {
    if (qipEdit) {
      setQipEdit(null);
      requestAnimationFrame(() => editableRef.current?.focus());
    } else exitCmdMode();
  });

  // 点选短语：整段替换命令态的查询文本；插入即命令完成，chip 随之收场
  const insertPhrase = (p: QuickPhrase): void => {
    applyValue(p.value.trim() ? p.value : p.key);
    exitCmdMode(true);
  };

  const savePhrase = (): void => {
    if (!qipEdit) return;
    setPhrases(previous => upsertQuickPhrase(previous, qipEdit.id, qipEdit.key, qipEdit.value).list);
    setQipEdit(null);
    requestAnimationFrame(() => editableRef.current?.focus());
  };

  /** 面板内键盘只管编辑表单（Esc 回列表 / Ctrl+Enter 存）；列表态键盘全在主输入框上 */
  const onQipKeyDown = (e: ReactKeyboardEvent): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setQipEdit(null);
      requestAnimationFrame(() => editableRef.current?.focus());
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      savePhrase();
    }
  };

  // 点输入框以外的页面区域收起（面板挂在 composer 内，点输入框/面板都不算外部）；不抢焦点
  useDismissOnOutsideClick(qipOpen, outsideRefs, () => {
    setCmdMode(null);
    setQipEdit(null);
    applyValue('');
  });

  return {
    cmdMode,
    qipOpen,
    qipPresence,
    phrases,
    setPhrases,
    qipEdit,
    setQipEdit,
    qipFiltered,
    qipActive,
    setQipActive,
    composerRef,
    qipRef,
    qipKeyRef,
    qipValueRef,
    enterCmdMode,
    exitCmdMode,
    insertPhrase,
    savePhrase,
    onQipKeyDown
  };
}
