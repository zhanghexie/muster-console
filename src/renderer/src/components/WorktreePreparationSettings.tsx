import { ErrorTip } from './ErrorTip';
import React from 'react';
import { useWorktreePreparationResource } from '../hooks/useWorktreePreparationResource';
import { useTranslation } from 'react-i18next';
import { pathKey } from '../../../shared/pathKey';
import { sourceRootsFor } from '../../../shared/workspaceRoots';
import type { WorktreeRepoPreparation } from '../../../shared/worktreePreparation';
import { CustomSelect } from './CustomSelect';
import { usePresence } from './motion';

function recipeKey(recipe: Pick<WorktreeRepoPreparation, 'rootId' | 'relativePath'>): string {
  return JSON.stringify([recipe.rootId, pathKey(recipe.relativePath)]);
}

function CommandFields({ label, commands, disabled, onChange }: {
  label: string; commands: string[]; disabled: boolean; onChange: (commands: string[]) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return <div className="worktree-preparation-commands">
    {commands.map((command, index) => <div key={index} className="worktree-preparation-command">
      <label>{t('{{label}}：命令 {{n}}', { label, n: index + 1 })}
        <textarea value={command} disabled={disabled} rows={3} spellCheck={false}
          onChange={event => onChange(commands.map((value, i) => i === index ? event.target.value : value))} />
      </label>
      <button type="button" className="ui-btn" disabled={disabled}
        aria-label={t('删除 {{label}} 命令 {{n}}', { label, n: index + 1 })}
        onClick={() => onChange(commands.filter((_, i) => i !== index))}>{t('删除命令')}</button>
    </div>)}
    <button type="button" className="ui-btn" disabled={disabled}
      aria-label={t('为 {{label}} 添加命令', { label })} onClick={() => onChange([...commands, ''])}>{t('添加命令')}</button>
  </div>;
}

/** Independent, explicit save: cancelling the workspace form does not undo saved commands. */
export function WorktreePreparationSettings({ workspaceId, active, busy }: {
  workspaceId: string; active: boolean; busy?: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { expanded, setExpanded, snapshot, commands, setCommands, recipes, setRecipes, exclusions, setExclusions,
    exclusionSelection, setExclusionSelection, choices, selection, setSelection, loading, saving, error, warning, notice,
    setReload, scoped, locked, edit, save, refreshRepositories } = useWorktreePreparationResource(workspaceId, active, busy);
  const presence = usePresence(active && expanded);

  const available = choices.filter(choice => !recipes.some(recipe => recipeKey(recipe) === recipeKey(choice)));
  const exclusionChoices = choices.filter(choice => !!choice.relativePath && !exclusions.some(exclusion => recipeKey(exclusion) === recipeKey(choice)));
  return <section className="create-ws-field worktree-preparation">
    <button type="button" className="ui-btn" aria-expanded={expanded && active} aria-controls="worktree-preparation-body"
      disabled={locked} onClick={() => setExpanded(value => !value)}>{t('隔离准备命令')}</button>
    <div className={`acc${presence.stage === 'in' ? ' is-open' : ''}`} {...presence.spread} aria-hidden={!active || !expanded}
      {...(!active || !expanded ? { inert: '' } : {})}><div className="acc-body">
      {presence.mounted ? <div id="worktree-preparation-body" className="worktree-preparation-body">
        <p className="create-ws-codeindex-hint">{t('全部隔离仓建好后执行。工作区命令在主容器执行一次，仓级命令只在选中的隔离仓执行。')}</p>
        <p className="create-ws-codeindex-hint">{t('每个输入框是一条完整命令，可包含多行。命令独立保存；保存不会执行，取消工作区设置不会撤销已保存命令。')}</p>
        {loading ? <span>{t('正在读取准备命令…')}</span> : null}
        {scoped && !loading ? <>
          <strong>{t('自动隔离排除')}</strong>
          <p className="create-ws-codeindex-hint">{t('参考仓及其子仓可排除出自动隔离，仍可在 Git 中浏览。显式选仓可覆盖排除。')}</p>
          {exclusions.map((exclusion, index) => {
            const root = sourceRootsFor(snapshot!.workspace).find(root => root.id === exclusion.rootId);
            const label = `${root?.label || root?.path || exclusion.rootId} / ${exclusion.relativePath || t('（源文件夹根）')}`;
            return <div key={recipeKey(exclusion)} className="worktree-preparation-recipe">
              <strong>{label}</strong>
              {root ? <small className="worktree-preparation-source">{root.path}</small> : null}
              <button type="button" className="ui-btn" disabled={locked} aria-label={t('取消排除 {{label}}', { label })}
                onClick={() => edit(() => setExclusions(exclusions.filter((_, i) => i !== index)))}>{t('取消排除')}</button>
            </div>;
          })}
          <CustomSelect value={exclusionSelection} onChange={setExclusionSelection} disabled={locked || !exclusionChoices.length}
            ariaLabel={t('自动隔离排除仓库')} placeholder={t('选择参考仓')}
            menuClassName="task-source-options" options={exclusionChoices.map(choice => ({ value: choice.key, label: `${choice.sourceLabel} / ${choice.name} · ${choice.path}` }))} />
          <button type="button" className="ui-btn" disabled={locked || !exclusionChoices.some(choice => choice.key === exclusionSelection)} onClick={() => {
            const choice = exclusionChoices.find(choice => choice.key === exclusionSelection); if (!choice) return;
            edit(() => setExclusions([...exclusions, { rootId: choice.rootId, relativePath: choice.relativePath }])); setExclusionSelection('');
          }}>{t('添加排除仓库')}</button>
          <strong>{t('工作区准备命令')}</strong>
          <CommandFields label={t('工作区')} commands={commands} disabled={locked} onChange={next => edit(() => setCommands(next))} />
          <strong>{t('仓库准备命令')}</strong>
          {recipes.map((recipe, index) => {
            const root = sourceRootsFor(snapshot!.workspace).find(root => root.id === recipe.rootId);
            const label = `${root?.label || root?.path || recipe.rootId} / ${recipe.relativePath || t('（源文件夹根）')}`;
            return <div key={recipeKey(recipe)} className="worktree-preparation-recipe">
              <strong>{label}</strong>
              {root ? <small className="worktree-preparation-source">{root.path}</small> : null}
              {!root ? <span role="alert">{t('该源文件夹已移除，请删除对应准备命令。')}</span> : null}
              <CommandFields label={label} commands={recipe.commands} disabled={locked}
                onChange={next => edit(() => setRecipes(recipes.map((value, i) => i === index ? { ...value, commands: next } : value)))} />
              <button type="button" className="ui-btn" disabled={locked} aria-label={t('删除 {{label}} 仓库配置', { label })}
                onClick={() => edit(() => setRecipes(recipes.filter((_, i) => i !== index)))}>{t('删除仓库配置')}</button>
            </div>;
          })}
          <CustomSelect value={selection} onChange={setSelection} disabled={locked || !available.length}
            ariaLabel={t('准备命令目标仓库')} placeholder={t('选择要配置的仓库')}
            menuClassName="task-source-options" options={available.map(choice => ({ value: choice.key, label: `${choice.sourceLabel} / ${choice.name} · ${choice.path}` }))} />
          <div className="worktree-preparation-actions">
            <button type="button" className="ui-btn" disabled={locked || !available.some(choice => choice.key === selection)} onClick={() => {
              const choice = available.find(choice => choice.key === selection); if (!choice) return;
              edit(() => setRecipes([...recipes, { rootId: choice.rootId, relativePath: choice.relativePath, commands: [] }])); setSelection('');
            }}>{t('添加仓库配置')}</button>
            <button type="button" className="ui-btn" disabled={locked} onClick={() => void refreshRepositories()}>{t('刷新仓库')}</button>
          </div>
          <button type="button" className="ui-btn" disabled={locked} onClick={() => void save()}>{saving ? t('保存中…') : t('保存准备命令')}</button>
        </> : null}
        {warning ? <p role="status">{warning}</p> : null}
        {error ? <ErrorTip message={error} /> : null}
        {notice ? <p role="status">{notice}</p> : null}
        <button type="button" className="ui-btn" disabled={locked} title={t('丢弃未保存的准备命令，重新读取配置')}
          onClick={() => setReload(value => value + 1)}>{t('重新加载配置')}</button>
      </div> : null}
    </div></div>
  </section>;
}
