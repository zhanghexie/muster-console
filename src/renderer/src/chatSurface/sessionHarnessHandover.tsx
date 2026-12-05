import { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { CanvasHandoverDraft } from '../../../shared/canvasHandover';
import type { AgentRuntimeEntry, SessionMeta, WorkspaceInfo } from '../../../shared/types';
import { cliCapabilities } from '../../../shared/cliLaunchOptions';
import type { HarnessPickerIdentity } from '../../../shared/harnessPicker';
import type { PickerSelection } from '../components/HarnessModelPicker';
import { NewTaskDialog, validateLaunchPickerSelection } from '../components/NewTaskDialog';
import { useCanvasHandoverDraft } from '../hooks/useCanvasHandoverDraft';
import { useScopedState } from '../hooks/useScopedState';
import { useRequestOwner } from '../hooks/useRequestOwner';
import { localizeGuiHostError } from '../../../shared/guiHostError';
import { jumpToSession } from '../sessionJump';
import { showTip } from '../tips';

export interface SessionHarnessHandover {
  manualModel: (harness: HarnessPickerIdentity) => boolean;
  validate: (selection: PickerSelection) => string | undefined;
  prepare: (selection: PickerSelection, trigger: HTMLElement | undefined, accept: () => boolean) => Promise<{ ok: boolean; error?: string }>;
}

/** The same host-owned draft and submission used by a handover on the canvas. */
export function useSessionHarnessHandover({ session, workspace, runtimes, active, busy }: {
  session?: SessionMeta;
  workspace?: WorkspaceInfo;
  runtimes: AgentRuntimeEntry[];
  active: boolean;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const report = useCallback((error: unknown) => showTip(localizeGuiHostError(error instanceof Error ? error.message : String(error)),
    { tone: 'error' }), []);
  const sessionId = session?.id;
  const workspaceId = workspace?.id;
  const scope = active && sessionId && workspaceId ? JSON.stringify([sessionId, workspaceId]) : undefined;
  const { draft: held, cancel } = useCanvasHandoverDraft(report, scope);
  const [draft, setDraft] = useScopedState<{ handover: CanvasHandoverDraft; selection: PickerSelection } | undefined>([scope], undefined);
  const [open, setOpen] = useScopedState([scope], false);
  const preparing = useRef(false);
  const opener = useRef<HTMLElement>();
  const owner = useRequestOwner(scope);
  const close = useCallback(() => {
    cancel();
    setOpen(false);
  }, [cancel, setOpen]);
  const canHandover = !!workspaceId && !!sessionId && !session?.archived && !session?.hidden;
  const action = useMemo<SessionHarnessHandover | undefined>(() => !canHandover ? undefined : {
    manualModel: harness => harness.surface === 'cli' && !!cliCapabilities(harness.runtimeId, runtimes.find(entry => entry.id === harness.runtimeId)?.manifest).model,
    validate: selection => busy ? t('源会话正在回复，请等待当前回合结束后交接') : validateLaunchPickerSelection(selection, runtimes),
    prepare: async (selection, trigger, accept) => {
      if (!scope || !sessionId || preparing.current || held.current) return { ok: false };
      if (busy) return { ok: false, error: t('源会话正在回复，请等待当前回合结束后交接') };
      const token = owner.begin();
      preparing.current = true;
      try {
        const result = await window.api.sessions.canvasHandover(sessionId, 'switch-harness');
        if (!owner.isCurrent(token)) {
          void window.api.sessions.canvasHandoverCancel(result.id).catch(report);
          return { ok: false };
        }
        const source = selection.catalog.source;
        if (result.workspaceId !== workspaceId || result.workspaceId !== source.workspaceId || result.sourceId !== sessionId || result.sourceRoot.rootId !== source.rootId) {
          void window.api.sessions.canvasHandoverCancel(result.id).catch(report);
          return { ok: false, error: t('准备交接期间源会话已变化，请重试') };
        }
        if (!accept()) {
          void window.api.sessions.canvasHandoverCancel(result.id).catch(report);
          return { ok: false };
        }
        held.current = result.id;
        opener.current = trigger;
        setDraft({ handover: result, selection });
        setOpen(true);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      } finally {
        preparing.current = false;
      }
    }
  }, [busy, canHandover, held, owner, report, runtimes, scope, sessionId, setDraft, setOpen, t, workspaceId]);
  const shown = draft?.handover.sourceId === sessionId && draft?.handover.workspaceId === workspaceId ? draft?.handover : undefined;
  return { action, node: shown && <NewTaskDialog key={shown.id} open={active && open} runtimes={runtimes} workspace={workspace}
    returnFocus={opener.current} initialName={shown.name} initialSource={shown.sourceRoot} lockedTask={shown.lockedTask}
    lockedTarget={draft?.selection} onClose={close}
    onDelegate={async ({ task, attachments, submissionId, supplement, runtime, isolate, name, advanced, source, isolationGroups }) => {
      const result = await window.api.sessions.delegate({
        task, attachments, submissionId, runtime, isolate, name: name || undefined, isolationGroups,
        handoverDraftId: shown.id, handoverSupplement: supplement ?? '', ...source, ...advanced
      });
      if (result.session || result.queued) held.current = undefined;
      if (result.session) void jumpToSession({ sessionId: result.session.id }).catch(report);
      else if (result.queued) showTip(t('交接任务已排队'));
      return result;
    }} /> };
}
