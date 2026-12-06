import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { HarnessPickerCatalog, HarnessPickerIdentity, HarnessPickerModel, HarnessPickerRequest } from '../../../shared/harnessPicker';
import { randomUuid } from '../../../shared/randomUuid';
import type { PickerInitialSelection } from '../components/HarnessModelPicker';

type ReadTarget =
  | Pick<Extract<HarnessPickerRequest, { source: unknown }>, 'source' | 'harness'>
  | Pick<Extract<HarnessPickerRequest, { sessionId: string }>, 'sessionId' | 'harness'>
  | Pick<Extract<HarnessPickerRequest, { dispatch: unknown }>, 'dispatch' | 'harness'>;

const identityKey = (harness?: HarnessPickerIdentity): string => harness
  ? JSON.stringify([harness.surface, harness.harnessId, harness.runtimeId, harness.acpPresetId ?? '']) : '';

/** Own the scoped native catalog request, cancellation and accepted snapshots. */
export function useHarnessPickerCatalog({ active, readTarget, targetKey, readKey, currentModelKey, refreshRevision,
  draft, setDraft, isSource, exact }: {
  active: boolean; readTarget: ReadTarget | undefined; targetKey: string | undefined; readKey: string;
  currentModelKey: string; refreshRevision: number; draft: PickerInitialSelection;
  setDraft: Dispatch<SetStateAction<PickerInitialSelection>>; isSource: boolean; exact?: boolean;
}) {
  const [read, setRead] = useState<{ targetKey: string; modelKey: string; dataKey?: string; catalog?: HarnessPickerCatalog; error?: string; loading: boolean }>();
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef<{ id: string; key: string; refresh: boolean; discoverReasoning?: true }>();
  const initialStamp = useRef<string>();
  const known = useRef(new Map<string, readonly HarnessPickerModel[]>());

  const load = async (refresh: boolean, discoverReasoning?: true): Promise<void> => {
    if (!active || !readTarget || !targetKey) return;
    const id = randomUuid();
    const operation = { id, key: readKey, refresh, discoverReasoning };
    request.current = operation;
    setRefreshing(refresh || discoverReasoning === true);
    const carry = (previous: typeof read) => previous?.targetKey === targetKey ? { catalog: previous.catalog, dataKey: previous.dataKey } : {};
    setRead(previous => ({ targetKey, modelKey: currentModelKey, loading: true, ...carry(previous) }));
    const current = (): boolean => request.current === operation;
    try {
      const result = await window.api.agentSession.readHarnessPickerCatalog({ ...readTarget, requestId: id, refresh,
        ...(discoverReasoning ? { discoverReasoning } : {}),
        ...(draft.model === undefined ? {} : { model: draft.model && { providerId: draft.model.providerId, modelId: draft.model.modelId } }) });
      if (!current()) return;
      if (!result.ok) {
        setRead(previous => ({ targetKey, modelKey: currentModelKey, loading: false, ...carry(previous), error: result.error }));
        return;
      }
      const next = result.catalog;
      if (!isSource && !initialStamp.current) initialStamp.current = next.sessionStamp;
      known.current.set(identityKey(next.harness), next.models);
      setRead({ targetKey, modelKey: currentModelKey, dataKey: currentModelKey, catalog: next, loading: false });
      if (!isSource && draft.model === undefined) {
        setDraft(previous => ({ ...previous, model: next.selectedModel ?? null, parameters: next.selectedParameters ?? {} }));
      } else if (isSource && draft.model === undefined) {
        const native = next.models.find(row => row.nativeLaunchModel === draft.nativeLaunchModel && !!draft.nativeLaunchModel);
        const first = exact && !next.defaultModel && next.state === 'ready' ? next.models[0] : undefined;
        const chosen = native ?? first;
        setDraft(previous => ({ ...previous, model: chosen ? { providerId: chosen.providerId, modelId: chosen.modelId } : null }));
      }
    } catch (error) {
      if (current()) setRead(previous => ({ targetKey, modelKey: currentModelKey, loading: false, ...carry(previous), error: String(error) }));
    } finally {
      if (current()) { request.current = undefined; setRefreshing(false); }
    }
  };
  const cancelRead = (): void => {
    const previous = request.current;
    request.current = undefined;
    if (previous) void window.api.agentSession.cancelHarnessModels(previous.id).catch(error => console.warn('[harness picker] cancel read failed', error));
  };
  useEffect(() => {
    if (readKey) void load(false);
    return cancelRead;
  }, [active, readKey, refreshRevision]);

  return { read, setRead, refreshing, setRefreshing, request, initialStamp, known, load, cancelRead };
}
