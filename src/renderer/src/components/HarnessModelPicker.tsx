import { useRequestOwner } from '../hooks/useRequestOwner';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useScopedState } from '../hooks/useScopedState';
import { useIpcEvent } from '../hooks/useIpcEvent';
import { ErrorTip } from './ErrorTip';
import React, { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  HarnessPickerCatalog, HarnessPickerChoice, HarnessPickerIdentity, HarnessPickerModel,
  HarnessPickerModelIdentity, HarnessPickerRequest
} from '../../../shared/harnessPicker';
import type { ModelParameterValues } from '../../../shared/modelParameters';
import { localizeGuiHostError } from '../../../shared/guiHostError';
import { HARNESS_CATALOG } from '../../../shared/harnessCatalog';
import { firstGrapheme } from '../../../shared/userAvatar';
import { HarnessIcon } from './HarnessIcon';
import { ModelPickerLayout, ModelPickerParameterFields } from './ModelPickerLayout';
import { OperationButton } from './OperationButton';
import { useHarnessPickerCatalog } from '../hooks/useHarnessPickerCatalog';
import { pickerModelGroups, pickerModelRows, pickerModelSelectionLabel, pickerModelTitle } from '../../../shared/harnessModelPresentation';
export { pickerModelRows } from '../../../shared/harnessModelPresentation';

type Source = Extract<HarnessPickerRequest, { source: unknown }>['source'];
export type PickerBoundTarget = { sessionId: string; selectHarness?: true } | { dispatch: { workspaceId: string; selectHarness?: true } };

export interface PickerInitialSelection {
  harness?: HarnessPickerIdentity;
  model?: HarnessPickerModelIdentity | null;
  parameters?: ModelParameterValues;
  nativeLaunchModel?: string;
}

export interface PickerSelection {
  harness: HarnessPickerIdentity;
  harnessLabel: string;
  model: HarnessPickerModel | null;
  parameters: ModelParameterValues;
  nativeLaunchModel?: string;
  catalog: HarnessPickerCatalog;
}

const identityKey = (harness?: HarnessPickerIdentity): string => harness
  ? JSON.stringify([harness.surface, harness.harnessId, harness.runtimeId, harness.acpPresetId ?? '']) : '';
const modelKey = (model?: HarnessPickerModelIdentity | null): string => model
  ? JSON.stringify([model.providerId, model.modelId]) : model === null ? 'default' : '';

interface Props {
  target: { source: Source; surface: HarnessPickerIdentity['surface'] } | PickerBoundTarget;
  initial?: PickerInitialSelection;
  surfaceSelection?: { cliDisabledReason?: string };
  exact?: boolean;
  disabled?: boolean;
  active?: boolean;
  confirmLabel: string | ((selection: PickerSelection) => string);
  defaultLabel?: string;
  manualModel?: (harness: HarnessPickerIdentity) => boolean;
  validate?: (selection: PickerSelection) => string | undefined;
  beforeConfirm?: (selection: PickerSelection) => Promise<boolean> | undefined;
  onCancel: () => void;
  onConfirm: (selection: PickerSelection) => Promise<{ ok: boolean; error?: string }> | { ok: boolean; error?: string };
}

export function HarnessModelPicker(props: Props): React.JSX.Element {
  const active = props.active !== false;
  const opening = useRef({ active, generation: 0 });
  if (active && !opening.current.active) opening.current.generation++;
  opening.current.active = active;
  const key = JSON.stringify([props.target, opening.current.generation]);
  if (props.surfaceSelection && 'source' in props.target) {
    return <LaunchPicker key={key} {...props} target={props.target} />;
  }
  return <HarnessPickerDraft key={key} {...props} />;
}

function LaunchPicker(props: Props & { target: { source: Source; surface: HarnessPickerIdentity['surface'] } }) {
  const { t } = useTranslation();
  const initialSurface = props.target.surface;
  const [surface, setSurface] = useState(initialSurface);
  const panelId = React.useId();
  const locked = props.surfaceSelection?.cliDisabledReason;
  return <>
    <div className="new-task-surfaces" role="tablist" aria-label={t('会话类型')}>
      {(['gui', 'cli'] as const).map(kind =>
        <button key={kind} id={panelId + kind} type="button" role="tab" aria-selected={surface === kind}
          aria-controls={panelId} tabIndex={surface === kind ? 0 : -1}
          disabled={kind === 'cli' && !!locked} title={kind === 'cli' ? locked : undefined}
          onKeyDown={event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next = locked || event.key === 'Home' ? 'gui' : event.key === 'End' || kind === 'gui' ? 'cli' : 'gui';
            setSurface(next);
            document.getElementById(panelId + next)?.focus();
          }}
          onClick={() => setSurface(kind)}>{kind.toUpperCase()}</button>)}
    </div>
    {surface === 'gui' && locked ? <span className="new-task-note">{locked}</span> : null}
    <div className="launch-picker-panel" id={panelId} role="tabpanel" aria-labelledby={panelId + surface}>
      <HarnessPickerDraft key={surface} {...props} target={{ ...props.target, surface }}
        initial={surface === initialSurface ? props.initial : undefined} />
    </div>
  </>;
}

function HarnessPickerDraft({ target, initial, exact, disabled, active = true, confirmLabel, defaultLabel, manualModel, validate, beforeConfirm, onCancel, onConfirm }: Props) {
  const { t } = useTranslation();
  const groupLabelPrefix = React.useId();
  const sourceTarget = 'source' in target ? target : undefined;
  const dispatchTarget = 'dispatch' in target && target.dispatch.selectHarness ? target.dispatch.workspaceId : undefined;
  const sessionId = 'sessionId' in target && target.selectHarness ? target.sessionId : undefined;
  const chooseHarness = !!sourceTarget || !!dispatchTarget || !!sessionId;
  const [draft, setDraft] = useState<PickerInitialSelection>(() => initial ?? {});
  const [selectionRevision, setSelectionRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [committing, setCommitting] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  const [refreshRevision, setRefreshRevision] = useState(0);
  const committed = useRef(false);
  const confirmOwner = useRequestOwner(active);

  const sourceKey = dispatchTarget ?? sessionId ?? (sourceTarget && JSON.stringify(sourceTarget.source));
  const surface = dispatchTarget || sessionId ? 'gui' : sourceTarget?.surface;
  const [availabilityRevision, setAvailabilityRevision] = useState(0);
  const [availability, setAvailability] = useScopedState<{ choices: HarnessPickerChoice[]; error?: string } | undefined>([sourceKey, surface], undefined);
  const choicesQuery = useAsyncQuery(active && chooseHarness ? [sourceKey, surface, availabilityRevision] : null,
    () => window.api.agentSession.listHarnessPickerChoices());
  const [seenChoices, setSeenChoices] = useState(choicesQuery.data);
  if (!choicesQuery.loading && choicesQuery.data && choicesQuery.data !== seenChoices) {
    setSeenChoices(choicesQuery.data); setAvailability({ choices: choicesQuery.data.choices });
  }
  const [seenChoiceError, setSeenChoiceError] = useState(choicesQuery.error);
  if (!choicesQuery.loading && choicesQuery.error && choicesQuery.error !== seenChoiceError) {
    setSeenChoiceError(choicesQuery.error);
    setAvailability(previous => ({ choices: previous?.choices ?? [], error: String(choicesQuery.error) }));
  }
  useIpcEvent('runtimes:changed', active && chooseHarness ? () => setAvailabilityRevision(value => value + 1) : null);
  useIpcEvent('runtimes:availabilityChanged', active && chooseHarness ? () => setAvailabilityRevision(value => value + 1) : null);

  const choices = availability?.choices.filter(choice => choice.surface === surface) ?? [];
  const requestedHarness = draft.harness ?? initial?.harness;
  const selected = choices.find(choice => choice.available && (requestedHarness ? identityKey(choice) === identityKey(requestedHarness) : !sessionId));
  if (selected && !requestedHarness) setDraft(previous => ({ ...previous, harness: selected }));
  const identity = selected && {
    harnessId: selected.harnessId, runtimeId: selected.runtimeId, surface: selected.surface, acpPresetId: selected.acpPresetId
  };
  const readTarget = sourceTarget ? identity && { source: sourceTarget.source, harness: identity }
    : dispatchTarget ? identity && { dispatch: { workspaceId: dispatchTarget }, harness: identity }
      : sessionId ? identity ? { sessionId, harness: identity } : !requestedHarness ? { sessionId } : undefined
      : 'sessionId' in target ? { sessionId: target.sessionId } : 'dispatch' in target ? { dispatch: { workspaceId: target.dispatch.workspaceId } } : undefined;
  const targetKey = readTarget && JSON.stringify(readTarget);
  const currentModelKey = modelKey(draft.model);
  const readKey = targetKey ? `${targetKey}\0${currentModelKey}` : '';
  const { read, setRead, refreshing, setRefreshing, request, initialStamp, known, load, cancelRead } = useHarnessPickerCatalog({
    active, readTarget, targetKey, readKey, currentModelKey, refreshRevision, draft, setDraft, isSource: !!sourceTarget, exact
  });
  const [previousChoiceScope, setPreviousChoiceScope] = useState({ sourceKey, surface, active });
  if (previousChoiceScope.sourceKey !== sourceKey || previousChoiceScope.surface !== surface || previousChoiceScope.active !== active) {
    setPreviousChoiceScope({ sourceKey, surface, active }); if (active) known.current.clear();
  }
  const displayed = read?.targetKey === targetKey ? read : undefined;
  const catalog = displayed?.catalog;
  const loading = !!targetKey && (!displayed || displayed.loading || displayed.modelKey !== currentModelKey);
  const runtimeReady = !!catalog && displayed?.dataKey === currentModelKey;
  const fixedHarness = !chooseHarness ? catalog?.harness : undefined;
  const installedHarness = selected ?? fixedHarness ?? (sessionId ? catalog?.harness : undefined);
  const harnessKey = identityKey(installedHarness);
  const harnessLabel = selected?.label || choices.find(choice => identityKey(choice) === harnessKey)?.label ||
    HARNESS_CATALOG.find(entry => entry.id === installedHarness?.harnessId)?.name || installedHarness?.harnessId || '';
  const parameterReady = !loading && runtimeReady && catalog?.parameterState === 'ready';
  const stampChanged = !sourceTarget && !!catalog && !!initialStamp.current && initialStamp.current !== catalog.sessionStamp;

  useIpcEvent('agentSession:modelCatalogUpdated', (!active || !catalog) ? null : event => {
    if (request.current?.refresh || event.requestId === request.current?.id && !!event.requestId ||
        event.runtimeId !== catalog.harness.runtimeId || event.agentId !== catalog.harness.acpPresetId ||
        event.workspaceId !== catalog.source.workspaceId || event.rootId !== catalog.source.rootId ||
        event.cwd !== undefined && event.cwd !== catalog.source.cwd) return;
    if (event.error) setRead(previous => previous && { ...previous, error: event.error });
    else setRefreshRevision(value => value + 1);
  });
  useIpcEvent('agentSession:coreReasoningCatalogUpdated', (!active || !targetKey || (installedHarness && installedHarness.runtimeId !== 'pi')) ? null : () => {
    if (!request.current?.discoverReasoning) setRefreshRevision(value => value + 1);
  });

  const search = query.trim().toLocaleLowerCase();
  const matches = (...parts: Array<string | undefined>): boolean => !search || parts.some(value => value?.toLocaleLowerCase().includes(search));
  const matchesModel = (row: HarnessPickerModel): boolean => matches(row.label, row.group?.label, row.group?.id, row.detail, row.modelId, row.providerId, row.nativeLaunchModel);
  const visibleHarnesses = choices.filter(choice => matches(choice.label) || known.current.get(identityKey(choice))?.some(matchesModel));
  const models = pickerModelRows(catalog?.models ?? []);
  const visibleModels = models.filter(row => matches(harnessLabel) || matchesModel(row));
  const chosenModel = models.find(row => modelKey(row) === currentModelKey || draft.nativeLaunchModel && row.nativeLaunchModel === draft.nativeLaunchModel);
  const manual = !!installedHarness && !!manualModel?.(installedHarness);
  const nativeLaunchModel = draft.nativeLaunchModel ?? chosenModel?.nativeLaunchModel;
  const follows = defaultLabel ?? t(installedHarness?.surface === 'cli' ? '跟随 CLI 配置'
    : dispatchTarget && installedHarness?.runtimeId === 'pi' ? '跟随全局' : '跟随引擎默认');
  const defaultAllowed = !!catalog && (!exact || !!catalog.defaultModel || catalog.state === 'unsupported');
  const modelEditable = catalog?.canSetModel !== false;
  const defaultVisible = defaultAllowed && modelEditable && catalog.state !== 'unsupported' && matches(follows, harnessLabel);
  const catalogControls = catalog?.parameterState === 'ready' ? catalog.parameters ?? [] : [];
  const controls = parameterReady ? catalogControls.map(control => {
    const override = draft.parameters?.[control.descriptor.id] ?? null;
    return { ...control, override, effectiveValue: override ?? (control.override === null ? control.effectiveValue : null) };
  }) : [];
  // The carried catalog is already scoped to this Harness and source. Its controls
  // preserve the column during a preview, but only the current controls are actionable.
  const visibleControls = loading ? catalogControls : controls;
  const canDiscoverReasoning = runtimeReady && !!catalog?.canDiscoverReasoning;
  const detectingReasoning = refreshing && request.current?.discoverReasoning === true;
  const discoveryHelpId = React.useId();
  const overrides = draft.parameters ?? {};
  const supportedParameters = Object.fromEntries(Object.entries(overrides).filter(([id, value]) =>
    controls.some(control => control.descriptor.id === id && control.descriptor.options.some(option => option.value === value))));
  const parametersValid = Object.keys(overrides).length === Object.keys(supportedParameters).length;
  const fixedModel = !sourceTarget && !modelEditable && draft.model && modelKey(draft.model) === modelKey(catalog?.selectedModel)
    ? { ...draft.model, label: draft.model.modelId } : null;
  const choiceValid = !!chosenModel || !!fixedModel || !!(manual && nativeLaunchModel?.trim()) || draft.model === null && defaultAllowed;
  const selection = catalog && choiceValid ? { harness: catalog.harness, harnessLabel, model: chosenModel ?? fixedModel, parameters: overrides,
    ...(nativeLaunchModel?.trim() ? { nativeLaunchModel: nativeLaunchModel.trim() } : {}), catalog } : undefined;
  const validationError = selection && validate?.(selection);
  const canConfirm = active && !disabled && !committing && !loading && runtimeReady && !!selection && parametersValid && !stampChanged && !validationError && !displayed?.error;

  const selectHarness = (choice: HarnessPickerChoice): void => {
    if (identityKey(choice) === harnessKey) return;
    cancelRead(); setConfirmError('');
    setSelectionRevision(value => value + 1);
    setDraft({ harness: choice });
  };
  const selectModel = (row: HarnessPickerModel | null): void => {
    if (modelKey(row) === currentModelKey && !draft.nativeLaunchModel) return;
    cancelRead(); setConfirmError('');
    setSelectionRevision(value => value + 1);
    setDraft(previous => ({ ...previous, model: row && { providerId: row.providerId, modelId: row.modelId }, nativeLaunchModel: undefined, parameters: {} }));
  };
  const confirm = async (): Promise<void> => {
    if (!canConfirm || committed.current || !selection) return;
    const epoch = confirmOwner.begin();
    committed.current = true;
    setConfirmError('');
    try {
      const confirmation = beforeConfirm?.(selection);
      if (confirmation && (!await confirmation || !confirmOwner.isCurrent(epoch))) return;
      setCommitting(true);
      const result = await onConfirm(selection);
      if (confirmOwner.isCurrent(epoch) && !result.ok) setConfirmError(result.error || t('模型切换失败'));
    } catch (error) {
      if (confirmOwner.isCurrent(epoch)) setConfirmError(error instanceof Error ? error.message : String(error));
    } finally {
      committed.current = false;
      if (confirmOwner.isCurrent(epoch)) setCommitting(false);
    }
  };

  const optionsLocked = !active || disabled || committing;
  const cancelLookup = () => {
    cancelRead(); setRefreshing(false); setRead(previous => previous && { ...previous, loading: false });
  };
  const error = availability?.error || displayed?.error || validationError || confirmError || (stampChanged ? t('会话配置已变化，请重新读取') : '');
  const columns: React.ComponentProps<typeof ModelPickerLayout>['columns'] = [];
  if (chooseHarness) columns.push({ id: 'harness', label: t('Harness'), selectable: !optionsLocked && visibleHarnesses.some(choice => choice.available),
    content: <div role="tablist" aria-label={t('Harness')} aria-orientation="vertical">
      {visibleHarnesses.map(choice => <button key={identityKey(choice)} type="button" role="tab" data-picker-choice={identityKey(choice)}
        className="harness-picker-option" aria-selected={harnessKey === identityKey(choice)} disabled={optionsLocked || !choice.available}
        title={choice.warning || choice.label} onClick={() => selectHarness(choice)}>
        <HarnessIcon harnessId={choice.harnessId} size={17} /><span>{choice.label}</span>
        {!choice.available ? <small>{choice.warning || t('当前不可用')}</small> : null}
      </button>)}
      {!availability ? <p role="status">{t('正在检测 Worker…')}</p> : !visibleHarnesses.length ? <p role="status">{t('没有匹配的 Harness')}</p> : null}
      {availability && requestedHarness && !selected ? <p role="status">{t('所选 Agent 当前不可用，请重新选择或前往设置检查。')}</p> : null}
    </div>
  });
  const showModels = modelEditable && catalog?.state !== 'unsupported';
  if (!chooseHarness && (showModels || !visibleControls.length) || !!targetKey && chooseHarness && showModels || manual) columns.push({
    id: 'models', label: t('模型'), selectable: !optionsLocked && showModels && (defaultVisible || visibleModels.length > 0),
    content: <>
      {fixedHarness ? <div className="model-picker-heading"><HarnessIcon harnessId={fixedHarness.harnessId} size={18} /><strong>{harnessLabel}</strong></div> : null}
      {showModels && (defaultVisible || visibleModels.length) ? <div className="harness-picker-model-list" role="listbox" aria-label={t('模型')}>
        {defaultVisible ? <button type="button" role="option" data-picker-choice="default" className="harness-picker-option" disabled={optionsLocked}
          aria-selected={draft.model === null && !draft.nativeLaunchModel} onClick={() => selectModel(null)}>{follows}</button> : null}
        {pickerModelGroups(visibleModels).map((section, index) => {
          const labelId = section.group ? `${groupLabelPrefix}-${index}` : undefined;
          const initial = firstGrapheme(section.label?.toUpperCase() ?? '');
          return <div key={section.group?.id ?? ''} role={section.group ? 'group' : 'presentation'} aria-labelledby={labelId}>
            {labelId ? <div className="model-catalog-group-heading" aria-hidden="true">
              {initial ? <span className="model-catalog-group-initial">{initial}</span> : null}
              <span id={labelId}>{section.label}</span>
            </div> : null}
            {section.items.map(row => <button key={modelKey(row)} type="button" role="option" data-picker-choice={modelKey(row)}
              className="harness-picker-option harness-picker-model-option" disabled={optionsLocked}
              aria-selected={modelKey(row) === modelKey(chosenModel)} title={pickerModelTitle(row)} onClick={() => selectModel(row)}>
              <span className="model-catalog-name">{row.label}</span>{row.detail ? <> <small className="model-catalog-detail">{row.detail}</small></> : null}
            </button>)}
          </div>;
        })}
      </div> : null}
      {loading && !catalog ? <p role="status">{t('正在读取模型目录…')}</p> : search && !visibleModels.length && !defaultVisible ? <p>{t('没有匹配的已读取模型')}</p> : null}
      {!sourceTarget && !loading && modelEditable && draft.model && !chosenModel ? <p role="status">{t('当前模型 {{model}} 不在可选目录中。', { model: draft.model.modelId })}</p> : null}
      {catalog?.warning ? <p role="status">{localizeGuiHostError(catalog.warning)}</p> : null}
      {!canDiscoverReasoning && catalog?.parameterWarning && catalog.parameterWarning !== catalog.warning ? <p role="status">{localizeGuiHostError(catalog.parameterWarning)}</p> : null}
      {catalog?.canRefresh ? <OperationButton className="btn tiny harness-picker-refresh" type="button" disabled={optionsLocked}
        onAction={() => { cancelRead(); return load(true); }}>{t('刷新模型目录')}</OperationButton> : null}
      {!loading && (displayed?.error || stampChanged) ? <button type="button" className="btn tiny" onClick={() => {
        cancelRead(); initialStamp.current = undefined; setConfirmError(''); void load(false);
      }}>{t('重新读取会话设置')}</button> : null}
      {refreshing && !detectingReasoning ? <button type="button" className="btn tiny" onClick={cancelLookup}>{t('取消读取')}</button> : null}
      {manual ? <label className="harness-picker-manual">{t('模型 ID')}
        <input className="s-input mono" value={nativeLaunchModel ?? ''} disabled={optionsLocked} maxLength={256}
          onChange={event => { const value = event.target.value; setDraft(previous => ({ ...previous, model: null, nativeLaunchModel: value, parameters: {} })); }} />
      </label> : null}
    </>
  });
  if (visibleControls.length || canDiscoverReasoning) columns.push({ id: 'parameters', label: t('模型参数'), selectable: !optionsLocked && !loading && (parameterReady || canDiscoverReasoning), pending: loading,
    content: <>{fixedHarness && !showModels ? <div className="model-picker-heading"><HarnessIcon harnessId={fixedHarness.harnessId} size={18} /><strong>{harnessLabel}</strong></div> : null}
    <ModelPickerParameterFields controls={visibleControls} disabled={optionsLocked} pending={loading} onChange={(id, value) => {
      setConfirmError('');
      setDraft(previous => {
        const parameters = { ...previous.parameters };
        if (value === null) delete parameters[id]; else parameters[id] = value;
        return { ...previous, parameters };
      });
    }} />
    {canDiscoverReasoning ? <>
      {!visibleControls.some(control => control.descriptor.semantic === 'reasoning') ? <div className="model-picker-heading">{t('思考强度')}</div> : null}
      <p role="status">{detectingReasoning ? t('正在向服务商检测思考档位…') : catalog?.reasoningDiscoveryWarning || catalog?.parameterWarning}</p>
      <p id={discoveryHelpId}>{t('先查询模型列表，必要时发送一次简短测试请求，可能计入服务商用量。')}</p>
      <OperationButton className="btn tiny harness-picker-refresh" type="button" disabled={optionsLocked || loading}
        aria-describedby={discoveryHelpId} onAction={() => { cancelRead(); return load(false, true); }}>{t('检测思考档位')}</OperationButton>
      {detectingReasoning ? <button type="button" className="btn tiny" onClick={cancelLookup}>{t('取消读取')}</button> : null}
    </> : null}</>
  });
  return <ModelPickerLayout columns={columns} query={query} onQuery={setQuery} searchLabel={t(chooseHarness ? '搜索 Harness 或已读取的模型' : '搜索模型')}
    onConfirm={() => void confirm()} canConfirm={canConfirm} selectionKey={`${targetKey}\0${selectionRevision}`}
    narrowSummary={[harnessLabel, chosenModel ? pickerModelSelectionLabel(chosenModel) : fixedModel?.label || nativeLaunchModel || (draft.model === null ? follows : draft.model?.modelId)].filter(Boolean).join(' · ')}
    pendingColumn={loading ? displayed?.catalog ? 'parameters' : 'models' : undefined}>
    {error ? <ErrorTip message={localizeGuiHostError(error)} /> : null}
    {parameterReady && !parametersValid && <p role="status">
      {t('部分已选模型参数不再可用。')}
      <button type="button" className="btn tiny" disabled={optionsLocked}
        onClick={() => { setConfirmError(''); setDraft(previous => ({ ...previous, parameters: supportedParameters })); }}>
        {t('清除失效参数')}
      </button>
    </p>}
    <div className="harness-picker-actions">
      <button type="button" className="btn" onClick={onCancel}>{t('取消')}</button>
      <button type="button" className="btn primary" disabled={!canConfirm} onClick={() => void confirm()}>
        {typeof confirmLabel === 'string' ? confirmLabel : selection ? confirmLabel(selection) : t('确认配置')}
      </button>
    </div>
  </ModelPickerLayout>;
}
