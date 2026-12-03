import React, { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { MutableRefObject } from 'react';
import type { MenuKind, SlashItem } from './composerHelpers';
import { composerCommandGroup, composerCommandIntent } from './composerHelpers';
import type { Presence } from '../motion';
import { IconChevronRight, IconFile, IconFolder } from '../icons';
import { COMPOSER_MENTION_FILTERS } from './useComposerSlashMenu';
import type { ComposerMentionFilter, ComposerMentionItem } from './useComposerSlashMenu';

interface Props {
  menu: MenuKind;
  slashItems: SlashItem[];
  mentionItems: ComposerMentionItem[];
  pathQuery: string;
  fileLoading: boolean;
  fileStatus?: string;
  activeIdx: number;
  menuRef: MutableRefObject<HTMLDivElement | null>;
  listId: string;
  workspaceId: string | null;
  onHover: (idx: number) => void;
  onApply: (idx: number) => void;
  canCompletePath: boolean;
  onComplete: (idx: number) => boolean;
  onPathBack: () => void;
  mentionFilter?: ComposerMentionFilter;
  onMentionFilter: (filter: ComposerMentionFilter) => void;
  presence?: Presence;
  emptyHint?: string;
}

/** /、@ 触发词候选菜单（纯展示）：斜杠命令/技能与工作区文件两个列表形态。 */
export function ComposerTriggerMenu({
  menu,
  slashItems,
  mentionItems,
  pathQuery,
  fileLoading,
  fileStatus,
  activeIdx,
  menuRef,
  listId,
  workspaceId,
  onHover,
  onApply,
  canCompletePath,
  onComplete,
  onPathBack,
  mentionFilter,
  onMentionFilter,
  emptyHint,
  presence
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const selectedRef = useCallback((node: HTMLButtonElement | null) => { node?.scrollIntoView({ block: 'nearest' }); }, []);
  const folder = pathQuery.slice(0, pathQuery.lastIndexOf('/') + 1);
  const emptyReference = !workspaceId ? t('无工作区') : mentionFilter === 'session' ? t('无匹配会话')
    : mentionFilter === 'tab' ? t('无匹配页签') : t('无匹配文件');
  const mentionFilterLabels = { all: t('全部'), file: t('文件'), session: t('会话'), tab: t('页签') };
  const commandGroupLabels = { session: t('会话操作'), input: t('输入工具'), engine: t('当前引擎'), skill: t('技能') };
  const hasReferences = mentionItems.some(item => item.id !== 'include-archived');
  return (
    <div className={`agent-composer-menu${menu === 'at' ? ' is-mention-menu' : ''}${presence ? ' mp-pop' : ''}`} ref={menuRef}
      // A press can open another popover before document-level outside-click handlers run.
      onMouseDown={presence ? event => event.stopPropagation() : undefined}
      data-mp-stage={presence?.stage} aria-hidden={presence?.stage === 'out'}
      {...(presence?.stage === 'out' ? { inert: '' } : {})}>
      {menu === 'slash' && slashItems.length === 0 && (
        <div className="agent-composer-menu-empty">{emptyHint ?? t('无匹配命令 / 技能')}</div>
      )}
      {menu === 'at' && mentionFilter && <div className="agent-composer-menu-filters" role="group" aria-label={t('筛选')}>
        {COMPOSER_MENTION_FILTERS.map(filter => <button key={filter} type="button" aria-pressed={mentionFilter === filter}
          onMouseDown={event => event.preventDefault()} onClick={() => onMentionFilter(filter)}>{mentionFilterLabels[filter]}</button>)}
      </div>}
      {menu === 'at' && folder && (
        <div className="agent-composer-menu-path">
          <button type="button" className="agent-composer-menu-back" aria-label={t('上一级目录')}
            title={t('上一级目录')} onMouseDown={event => event.preventDefault()} onClick={onPathBack}><IconChevronRight aria-hidden="true" /></button>
          <span title={folder}>{folder}</span>
        </div>
      )}
      <div className={menu === 'at' ? 'agent-composer-mention-results' : undefined}>
      {menu === 'at' && fileLoading && <div className="agent-composer-menu-empty">{t('搜索文件中…')}</div>}
      {menu === 'at' && !fileLoading && (fileStatus || !hasReferences) && (
        <div className="agent-composer-menu-empty" role="status">
          {fileStatus || emptyReference}
        </div>
      )}
      <div id={listId} role="listbox" aria-label={menu === 'at' ? t('引用') : t('命令')} aria-busy={fileLoading || undefined}>
      {menu === 'slash' &&
        slashItems.map((item, i) => (
          <React.Fragment key={item.id}>
          {(i === 0 || composerCommandGroup(slashItems[i - 1]) !== composerCommandGroup(item)) &&
            <div className="agent-composer-menu-group" role="presentation">{commandGroupLabels[composerCommandGroup(item)]}</div>}
          <button
            id={listId + '-' + i}
            type="button"
            ref={i === activeIdx ? selectedRef : undefined}
            role="option"
            tabIndex={-1}
            aria-selected={i === activeIdx}
            data-active={i === activeIdx ? 'true' : undefined}
            className={`agent-composer-menu-item is-path${i === activeIdx ? ' is-active' : ''}`}
            title={[item.label, item.description, item.insert].filter(Boolean).join('\n')}
            onMouseEnter={() => onHover(i)}
            onMouseDown={ev => ev.preventDefault()}
            onClick={() => onApply(i)}
          >
            <span className="agent-composer-path-item-text">
              <span className="agent-composer-menu-label">{item.label}</span>
              <span className="agent-composer-menu-desc">{item.description}</span>
            </span>
            <span className="agent-composer-menu-intent">{composerCommandIntent(item)}</span>
          </button>
          </React.Fragment>
        ))}
      {menu === 'at' && mentionItems.map((item, i) => {
          const active = i === activeIdx;
          const option = {
            id: listId + '-' + i,
            type: 'button' as const,
            role: 'option',
            ref: active ? selectedRef : undefined,
            'aria-selected': active,
            tabIndex: -1,
            className: `agent-composer-menu-item is-path${active ? ' is-active' : ''}`,
            onMouseDown: (event: React.MouseEvent<HTMLButtonElement>) => event.preventDefault(),
            onClick: () => onApply(i)
          };
          if (!('file' in item)) return <button key={item.id} {...option}
            aria-disabled={!!item.disabledReason || undefined} title={item.disabledReason}
            aria-haspopup={item.id === 'harness' ? 'dialog' : undefined} onMouseEnter={() => onHover(i)}>
            <span className="agent-composer-path-item-text">
              <span className="agent-composer-menu-label">{item.label}</span>
              {(item.disabledReason || item.description) && <span className="agent-composer-menu-desc">{item.disabledReason || item.description}</span>}
            </span>
          </button>;
          const { file } = item;
          const label = file.displayPath ?? file.path;
          const parent = file.path.slice(0, file.path.lastIndexOf('/') + 1);
          const secondary = [file.rootLabel, !file.currentDirectory && parent !== folder ? parent : ''].filter(Boolean).join(' · ');
          const Icon = file.isDirectory ? IconFolder : IconFile;
          return (
          <button
            key={item.id}
            {...option}
            data-active={active ? 'true' : undefined}
            aria-label={file.currentDirectory ? t('引用当前文件夹') : '@' + label + (file.isDirectory ? '/' : '')}
            title={file.absolutePath}
            onMouseMove={() => { if (!active) onHover(i); }}
          >
            <Icon aria-hidden="true" />
            <span className="agent-composer-path-item-text">
              <span className="agent-composer-menu-label">
                {file.currentDirectory ? t('引用当前文件夹') : file.path.slice(file.path.lastIndexOf('/') + 1) + (file.isDirectory ? '/' : '')}
              </span>
              {secondary && <span className="agent-composer-menu-desc">{secondary}</span>}
            </span>
            {canCompletePath && file.isDirectory && !file.currentDirectory && <span aria-hidden="true" title={t('补全目录')}
              className="agent-composer-path-enter" onClick={event => {
                event.stopPropagation();
                onComplete(i);
              }}><IconChevronRight /></span>}
          </button>
          );
        })}
      </div>
      </div>
      {menu === 'at' && (mentionFilter || canCompletePath || hasReferences) && (
        <div className="agent-composer-menu-keys">
          {mentionFilter && <span><kbd>Shift+Tab</kbd> {t('切换筛选')}</span>}
          {canCompletePath && <span><kbd>Tab</kbd> {t('补全路径')}</span>}
          {hasReferences && <span><kbd>Enter</kbd> {t(mentionItems[activeIdx]?.id === 'harness' ? '打开' : '引用')}</span>}
        </div>
      )}
    </div>
  );
}
