import React from 'react';
import { useTranslation } from 'react-i18next';
import { MarkdownPreview } from '../components/MarkdownBody';

export function BoardTodoCard({ id, name, task, workspaceName, onEdit }: {
  id: string; name: string; task: string; workspaceName?: string; onEdit?: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const titleId = React.useId();
  const title = name.trim() || task.trim().split('\n')[0];
  return <div className="board-card board-todo-card" data-todo-id={id}
    role={onEdit ? 'button' : undefined} tabIndex={onEdit ? 0 : undefined}
    aria-labelledby={titleId} title={t('双击编辑代办')}
    onDoubleClick={onEdit ? event => { event.stopPropagation(); onEdit(); } : undefined}
    onKeyDown={onEdit ? event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onEdit(); }
    } : undefined}>
    <div className="board-card-head"><span className="board-todo-tag">{t('代办')}</span><span id={titleId} className="board-card-name"><MarkdownPreview text={title} /></span></div>
    <div className="board-todo-preview"><MarkdownPreview text={task} /></div>
    {workspaceName ? <div className="board-card-meta"><span className="board-card-ws">{workspaceName}</span></div> : null}
  </div>;
}
