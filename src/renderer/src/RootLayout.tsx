/**
 * 渲染层根分流（mobile-remote-interaction-plan）：手机表面（移动 UA / 触摸+窄视口，
 * 见 useMobileSurface）渲染 MobileApp 三级页面栈；桌面壳与桌面窄窗口维持原布局——
 * PanelHistory/Keybinding 是桌面面板体系的依赖，手机分支不挂载对方。
 *
 * 两分支各自 React.lazy：桌面树（App+xterm+面板）与手机树分 chunk——手机端
 * 不再下载桌面代码（首屏体积见 docs/features/performance.md）；
 * 懒 chunk 加载期间保留 root 外的 HTML 品牌加载标记；真实树提交后 BootReady 移除。换表面 = 刷新页面（判定在加载时锁定）。
 */
import { BootStatusBanner } from './components/BootStatusBanner';
import { BootReady } from './components/BootReady';
import React, { Suspense, useState, useSyncExternalStore } from 'react';
import { useAsyncQuery } from './hooks/useAsyncQuery';
import { useTimeoutAfter } from './hooks/useTimeoutAfter';
import { BootFailure } from './components/BootFailure';
import { useDocumentClass } from './hooks/useDocumentClass';
import { useMobileSurface } from './mobile/useMobileSurface';
import { PanelHistoryProvider } from './panelHistory';
import { KeybindingProvider } from './keybindings/KeybindingHost';
import { useWorkspaceAppearance } from './useWorkspaceAppearance';
import { useSessionStore, useWorkspaceStore } from './store';
import { isWebGateway } from './webGatewayEnvironment';
import { getSetupModelIssue, type MoveSetup } from './onboarding/setupProgress';
import { useSetupProgressRecord } from './onboarding/useSetupProgressRecord';
import { useScopedState } from './hooks/useScopedState';
import { BOOT_WAIT_TIMEOUT_MS, bootStatusSnapshot, subscribeBootStatus } from './bootStatus';
import { BrandBootLoader } from './components/BrandLoader';
import { showTip } from './tips';
import { t } from '../../shared/i18n';

const DesktopApp = React.lazy(() => import('./App').then((m) => ({ default: m.App })));
const WorkspaceRecovery = React.lazy(() => import('./onboarding/FirstRun').then((m) => ({ default: m.WorkspaceRecovery })));
const MobileApp = React.lazy(() => import('./mobile/MobileApp').then((m) => ({ default: m.MobileApp })));
const ExtensionDetachedWindow = React.lazy(() => import('./panels/ExtensionDetachedWindow').then((m) => ({ default: m.ExtensionDetachedWindow })));

/** 扩展独立窗口（加载时锁定，与表面判定同策略）：整个面板（iframe + AI 侧栏）一体。 */
const detachedExtensionWindow = window.location.hash.startsWith('#extension-window');

function ready(surface: React.JSX.Element): React.JSX.Element {
  return <><BootReady />{surface}</>;
}

function DesktopSurface(): React.JSX.Element | null {
  const { workspaces, activeWorkspaceId } = useWorkspaceStore();
  const { visibleSessions } = useSessionStore();
  const boot = useSyncExternalStore(subscribeBootStatus, bootStatusSnapshot);
  const [closingWorkspace, setClosingWorkspace] = useState(false);
  const [modelIssue, setModelIssue] = useState<ReturnType<typeof getSetupModelIssue>>();
  const hasWorkspace = workspaces.some(workspace => workspace.id === activeWorkspaceId);
  const hasSession = visibleSessions.some(session => session.type === 'terminal' && !!session.runtime &&
    !session.archived && !session.hidden && session.launchKind !== 'shell');
  const { record: saved, deferred, progress, checkingSandbox, notice: setupNotice, setNotice: setSetupNotice, save: commit } =
    useSetupProgressRecord(activeWorkspaceId !== null, workspaces.length > 0, hasWorkspace ? activeWorkspaceId : null, hasSession);
  const [configuredModelOverride, setConfiguredModelOverride] = useScopedState<boolean | undefined>([progress], undefined);
  const pending = activeWorkspaceId === null || checkingSandbox;
  const [slowSnapshot, setSlowSnapshot] = useScopedState([pending], false);
  useTimeoutAfter(pending ? BOOT_WAIT_TIMEOUT_MS : null, () => setSlowSnapshot(true));
  const restart = (): void => {
    setModelIssue(undefined);
    commit({ step: 'tools', deferred: [] });
  };

  const move: MoveSetup = (step, outcome) => {
    if (step === 'done' && (progress !== 'finish' || !hasWorkspace || !saved?.virtualPracticed)) return;
    const remaining = outcome ? deferred.filter(item => item !== outcome.step) : [...deferred];
    if (outcome?.skipped) remaining.push(outcome.step);
    if (step !== 'model') setModelIssue(undefined);
    commit({
      step, deferred: remaining,
      ...(step !== 'tools' && saved?.toolsChecked && { toolsChecked: true }),
      ...(saved?.virtualPracticed && { virtualPracticed: true }),
      ...(step === 'workspace' && hasWorkspace && activeWorkspaceId && { existingWorkspaceId: activeWorkspaceId })
    });
  };

  const configuredModelQuery = useAsyncQuery(progress === 'model' || progress === 'finish' ? [progress] : null,
    async () => !getSetupModelIssue((await window.api.config.get()).llm));
  const configuredModel = configuredModelOverride ?? configuredModelQuery.data ?? false;

  if (boot.phase === 'failed') return ready(<BootFailure error={boot.error ?? t('工作台启动失败')} />);
  if (boot.phase === 'degraded' || (pending && slowSnapshot)) return ready(<BootFailure waiting />);
  // Preserve the original orbit through snapshot loading and lazy imports.
  if (pending) return document.getElementById('boot-overlay') ? null : <BrandBootLoader />;
  // Keep the workbench alive until the close transaction releases its file views.
  if (progress === 'done' && !workspaces.length && !closingWorkspace) return ready(<WorkspaceRecovery onRestart={restart} />);
  return ready(<DesktopApp onWorkspaceClosePendingChange={setClosingWorkspace}
    onRestartSetup={progress === 'done' ? restart : undefined} setup={progress === 'done' ? undefined : {
      step: progress,
      deferred: [...deferred],
      hasWorkspace,
      hasSession,
      configuredModel,
      notice: setupNotice ?? (progress === 'model' ? modelIssue?.message : undefined),
      modelSettingsItem: progress === 'model' ? modelIssue?.settingsItem : undefined,
      move,
      onToolsChecked: () => commit({ step: 'model', toolsChecked: true, deferred: [...deferred] }),
      onVirtualPracticed: () => {
        if (progress === 'virtual' && saved?.toolsChecked && hasWorkspace) {
          commit({ step: 'board', toolsChecked: true, virtualPracticed: true, deferred: [...deferred] });
        }
      },
      onModelReturn: async () => {
        try {
          const config = await window.api.config.get();
          const issue = getSetupModelIssue(config.llm);
          setConfiguredModelOverride(!issue);
          if (progress === 'model') {
            if (!issue) move('workspace', { step: 'model', skipped: false });
            else { setModelIssue(issue); setSetupNotice(undefined); }
          }
        } catch {
          const message = t('读取模型设置失败，可以稍后在设置中重试。');
          if (progress === 'model') setSetupNotice(message);
          else showTip(message, { tone: 'error' });
        }
      }
    }} />);
}

export function RootLayout(): React.JSX.Element {
  useWorkspaceAppearance();
  const mobile = useMobileSurface();
  // is-mobile 挂 html 根：mobile.css 的壳级覆盖（composer 紧凑化等）共用同一开关
  useDocumentClass('is-mobile', mobile);

  return (
    <Suspense fallback={null}>
      {(detachedExtensionWindow || mobile || isWebGateway()) && <><BootReady /><BootStatusBanner /></>}
      {detachedExtensionWindow ? (
        <ExtensionDetachedWindow />
      ) : mobile ? (
        <MobileApp />
      ) : (
        // 桌面面板体系的 Provider 壳（原挂 main.tsx，重构分流时随 App 一并移入桌面分支；
        // App 首帧即调 usePanelHistory，缺壳必抛「usePanelHistory 必须在 PanelHistoryProvider 内使用」）
        <PanelHistoryProvider>
          <KeybindingProvider>
            {isWebGateway() ? <DesktopApp /> : <DesktopSurface />}
          </KeybindingProvider>
        </PanelHistoryProvider>
      )}
    </Suspense>
  );
}
