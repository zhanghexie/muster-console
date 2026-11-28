import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const renderer = path.join(root, 'src', 'renderer');
// Infrastructure paths reserve only the existing number of direct effect sites.
// The description names the concrete external resource they acquire or release.
const effectOwnerEntries = [
  ['src/renderer/src/agentApps/useChannelPage.ts', 1, 'channel inbox native page query and pagination invalidation'],
  ['src/renderer/src/agentApps/useFeishuStatus.ts', 1, 'workspace Feishu status stream and ordered snapshot'],
  ['src/renderer/src/agentApps/usePhoneFramePresentation.ts', 2, 'committed presentation and appearance bridge for sandboxed iframe'],
  ['src/renderer/src/agentChat/useBgTasks.ts', 2, 'background-task native snapshots and message stream lifecycle'],
  ['src/renderer/src/agentChat/usePaneControlRegistration.ts', 1, 'session pane control registration and teardown'],
  ['src/renderer/src/agentChat/useRecordingSnapshot.ts', 1, 'model recording snapshot and native event stream'],
  ['src/renderer/src/agentChat/useRequestDialogFocus.ts', 1, 'model-request overlay focus restoration'],
  ['src/renderer/src/backgroundCenterFiles.ts', 1, 'native center file backing registry and release after pane detach'],
  ['src/renderer/src/browser/useBookmarkFavicon.ts', 1, 'native browser favicon requests and bookmark cache publication'],
  ['src/renderer/src/browser/useBrowserGuest.ts', 2, 'native webview guest attachment and deferred release'],
  ['src/renderer/src/browser/useBrowserInteractionOwner.ts', 3, 'native browser picking and navigation activation lifecycle'],
  ['src/renderer/src/browser/useBrowserTabs.ts', 1, 'native webview tab stream and ordered snapshot'],
  ['src/renderer/src/browser/useBrowserWallpaper.ts', 1, 'native wallpaper read and visibility-aware load notices'],
  ['src/renderer/src/browser/useBrowserWorkspaceBridge.ts', 5, 'native browser shell ownership and right workspace reconciliation'],
  ['src/renderer/src/browser/useNativeTabActivation.ts', 1, 'native tab activation reconciliation with renderer selection'],
  ['src/renderer/src/bubbleDiagnostics.ts', 1, 'window bubble diagnostics registration and restoration'],
  ['src/renderer/src/centerSplitStore.ts', 3, 'renderer central split selection bridge registration'],
  ['src/renderer/src/chatSurface/agentSessionSurface.tsx', 1, 'native agent session store and shared listener lifetime'],
  ['src/renderer/src/chatSurface/memoryCuratorSurface.ts', 2, 'native curator stores, subscriptions and eviction'],
  ['src/renderer/src/chatSurface/orchestratorFeedback.ts', 1, 'orchestrator notification sink registration and restoration'],
  ['src/renderer/src/chatSurface/safetySurface.ts', 1, 'native safety-review session subscription'],
  ['src/renderer/src/chatSurface/useChatFindRegistration.ts', 2, 'chat find DOM target registration and committed metadata'],
  ['src/renderer/src/chatSurface/useChatHistorySearch.ts', 1, 'debounced native history searches and cancellation'],
  ['src/renderer/src/chatSurface/useInterruptedDecision.ts', 1, 'pending interrupted-turn confirmation promise'],
  ['src/renderer/src/chatSurface/useInterruptedDialogFocus.ts', 1, 'interrupted-turn dialog native focus restoration'],
  ['src/renderer/src/chatSurface/useNoteTargets.ts', 1, 'committed session note target registration'],
  ['src/renderer/src/chatSurface/useSessionNoteStorage.ts', 2, 'session annotation persistence and pending DOM anchor release'],
  ['src/renderer/src/chatSurface/useStreamRevealTicker.ts', 1, 'shared stream animation frame task registration'],
  ['src/renderer/src/chatSurface/useTranscriptFindRange.ts', 1, 'scoped history-range request and stale cancellation'],
  ['src/renderer/src/chatSurface/useTranscriptScrollMemory.ts', 1, 'native scroll anchor memory and measurement timer'],
  ['src/renderer/src/chatSurface/useTranscriptViewportObserver.ts', 2, 'native transcript resize observer and history range lease'],
  ['src/renderer/src/chatSurface/useUiWidgetBridge.ts', 3, 'native widget state, artifact receipt lease and iframe presentation'],
  ['src/renderer/src/components/fileEditorNotes.ts', 2, 'CodeMirror and rendered file annotation target registration'],
  ['src/renderer/src/components/fileNoteMarks.ts', 1, 'temporary native annotation mark ownership and release'],
  ['src/renderer/src/components/motion.tsx', 2, 'animation timer cleanup'],
  ['src/renderer/src/components/useCliComposerPlacement.ts', 2, 'pointer geometry and local placement preference I/O'],
  ['src/renderer/src/components/useCliTerminalHold.ts', 3, 'native pointer hold listener and animation timer lifetime'],
  ['src/renderer/src/components/useQuickOpenQueries.ts', 2, 'native file enumeration and search request leases and cancellation'],
  ['src/renderer/src/components/useSessionsPeekHover.ts', 1, 'native hover delegation across the rail and portal'],
  ['src/renderer/src/editor/useFileEditorView.ts', 1, 'CodeMirror allocation, appearance subscription and destruction'],
  ['src/renderer/src/fileEditorState.ts', 1, 'committed native file editor snapshot registration'],
  ['src/renderer/src/frameBackdropChrome.ts', 1, 'native window chrome color and document class synchronization'],
  ['src/renderer/src/hooks/useAgentCenterFileSurface.ts', 3, 'native center file preparation, snapshot and release registrations'],
  ['src/renderer/src/hooks/useAgentRightPanelControl.ts', 5, 'right-panel IPC adapter registrations'],
  ['src/renderer/src/hooks/useArchivedRightTabsSync.ts', 2, 'archived right-tab record persistence and load errors'],
  ['src/renderer/src/hooks/useAsyncQuery.ts', 1, 'resource query cancellation and stale response rejection'],
  ['src/renderer/src/hooks/useAutoSave.ts', 2, 'debounced native document saves and timer disposal'],
  ['src/renderer/src/hooks/useBoardNeedsEdges.ts', 1, 'needs-you edge reconciliation with persisted read markers'],
  ['src/renderer/src/hooks/useCanvasHandoverDraft.ts', 1, 'pending canvas handover draft cancellation'],
  ['src/renderer/src/hooks/useCanvasHandoverJobs.ts', 1, 'canvas handover draft release on detach'],
  ['src/renderer/src/hooks/useCanvasLayoutSynchronization.ts', 1, 'canvas external layout synchronization and viewport fitting'],
  ['src/renderer/src/hooks/useCanvasLinkMenu.ts', 1, 'canvas link menu frame cancellation'],
  ['src/renderer/src/hooks/useCanvasPointerSession.ts', 2, 'canvas pointer capture and browser frame cancellation'],
  ['src/renderer/src/hooks/useCapabilityInventory.ts', 2, 'scoped inventory requests and refresh queue lifetime'],
  ['src/renderer/src/hooks/useCenterPaneDrag.ts', 2, 'native center pane pointer capture and gesture cancellation'],
  ['src/renderer/src/hooks/useCenterSettingsVisibility.ts', 1, 'committed center settings presence snapshot publication'],
  ['src/renderer/src/hooks/useCenterSnapPickerFocus.ts', 1, 'native center Snap picker focus lifecycle'],
  ['src/renderer/src/hooks/useCenterUtilityPresence.ts', 2, 'external mounted utility panel ownership and release'],
  ['src/renderer/src/hooks/useComposerAttachmentSnapshot.ts', 1, 'attachment draft resource and pending file subscription'],
  ['src/renderer/src/hooks/useComposerInsertBinding.ts', 1, 'single-consumer editor insertion claim'],
  ['src/renderer/src/hooks/useConnectedNode.ts', 1, 'native DOM connection observer and teardown'],
  ['src/renderer/src/hooks/useDeferredTaskEditorFocus.ts', 1, 'delayed task editor focus and timer cancellation'],
  ['src/renderer/src/hooks/useDismissOnOutsideClick.ts', 1, 'document pointer listener'],
  ['src/renderer/src/hooks/useDomEvent.ts', 1, 'typed window and document listener lifecycle'],
  ['src/renderer/src/hooks/useExtensionManagementResource.ts', 1, 'native extension management snapshot and scoped change subscription'],
  ['src/renderer/src/hooks/useExtensionPublishingResource.ts', 1, 'publishing account and submission native resource'],
  ['src/renderer/src/hooks/useExternalEvent.ts', 1, 'renderer service event subscription and teardown'],
  ['src/renderer/src/hooks/useFileDocumentPreview.ts', 1, 'document fetch and parsing, native Word mount and abort'],
  ['src/renderer/src/hooks/useFileRootUse.ts', 1, 'native file view lease and release'],
  ['src/renderer/src/hooks/useFilesPanelEditors.ts', 2, 'file editor handle ownership and draft persistence on detach'],
  ['src/renderer/src/hooks/useFilesPanelHistory.ts', 1, 'file navigation history source and scope synchronization'],
  ['src/renderer/src/hooks/useGitCommitDetails.ts', 2, 'keyed native commit detail query and warm cache'],
  ['src/renderer/src/hooks/useGitHistoryResource.ts', 1, 'native log pagination and warm workspace history cache'],
  ['src/renderer/src/hooks/useGitPreferenceHydration.ts', 3, 'workspace Git preference hydration and persistence barrier'],
  ['src/renderer/src/hooks/useGitPreferenceWriter.ts', 1, 'workspace-scoped native Git preference write lifetime'],
  ['src/renderer/src/hooks/useGitRemotePolling.ts', 1, 'visible Git repository polling and timer teardown'],
  ['src/renderer/src/hooks/useGitRepoBackground.ts', 3, 'background Git summary and diff request queues'],
  ['src/renderer/src/hooks/useGitRepoDiffResource.ts', 1, 'scoped native selected Git diff request'],
  ['src/renderer/src/hooks/useGitRepoListResource.ts', 1, 'native Git repository discovery and refresh'],
  ['src/renderer/src/hooks/useGitRepoRequestLifetime.ts', 3, 'native repository request invalidation and cancellation scope'],
  ['src/renderer/src/hooks/useGitRepoStatusResource.ts', 1, 'native repository status requests and refresh lifetime'],
  ['src/renderer/src/hooks/useGitScopedOperations.ts', 1, 'workspace-scoped Git IPC proxy creation and invalidation'],
  ['src/renderer/src/hooks/useHarnessCatalogCancellation.ts', 1, 'native model catalog request cancellation on scope change'],
  ['src/renderer/src/hooks/useHarnessModelSelections.ts', 1, 'native Harness selection preference snapshot and updates'],
  ['src/renderer/src/hooks/useHarnessPickerCatalog.ts', 1, 'native harness catalog request initialization and cancellation'],
  ['src/renderer/src/hooks/useHtmlPreviewLease.ts', 1, 'web HTML preview address allocation and revocation'],
  ['src/renderer/src/hooks/useIdleTask.ts', 1, 'idle scheduler registration and cancellation'],
  ['src/renderer/src/hooks/useIntersectionVisibility.ts', 1, 'native intersection observer and teardown'],
  ['src/renderer/src/hooks/useInterval.ts', 1, 'repeating timer registration and cancellation'],
  ['src/renderer/src/hooks/useIpcEvent.ts', 1, 'typed IPC subscription and teardown'],
  ['src/renderer/src/hooks/useMemoryFlowParticles.ts', 1, 'memory SVG animation frame scheduling and cancellation'],
  ['src/renderer/src/hooks/useModalFocus.ts', 1, 'native modal focus and background inert restoration'],
  ['src/renderer/src/hooks/useNativeCenterDrag.ts', 1, 'native center drag session and cleanup'],
  ['src/renderer/src/hooks/useNextAnimationFrame.ts', 1, 'browser animation-frame scheduling and cancellation'],
  ['src/renderer/src/hooks/useObjectUrl.ts', 1, 'browser object URL ownership and revocation'],
  ['src/renderer/src/hooks/useOrchestratorPanelScope.ts', 2, 'orchestrator history and fallback workspace registration'],
  ['src/renderer/src/hooks/usePaneFullscreen.ts', 3, 'browser fullscreen owner, keyboard handling and exit cleanup'],
  ['src/renderer/src/hooks/usePanelAxisFocus.ts', 2, 'native panel-axis command acknowledgement and timeout disposal'],
  ['src/renderer/src/hooks/usePanelCenterClose.ts', 1, 'native center-panel close transaction acknowledgement'],
  ['src/renderer/src/hooks/usePanelCenterFocus.ts', 1, 'native center-focus request registry'],
  ['src/renderer/src/hooks/usePanelRightReveal.ts', 2, 'native right-pane reveal acknowledgements and timeout disposal'],
  ['src/renderer/src/hooks/usePanelSplit.ts', 2, 'native center split geometry acknowledgements and timeout disposal'],
  ['src/renderer/src/hooks/usePendingAgentRightOpens.ts', 2, 'panel open acknowledgement timeouts and scope cancellation'],
  ['src/renderer/src/hooks/usePendingComposerInsert.ts', 1, 'committed pending editor insertion'],
  ['src/renderer/src/hooks/usePendingDecision.ts', 1, 'dialog decision promise cancellation on scope disposal'],
  ['src/renderer/src/hooks/usePollingQuery.ts', 1, 'serialized resource polling and cancellation'],
  ['src/renderer/src/hooks/usePrDetailResource.ts', 1, 'native pull request detail and versions pagination'],
  ['src/renderer/src/hooks/usePrListResource.ts', 1, 'native pull request list pagination and polling'],
  ['src/renderer/src/hooks/usePrPanelFocus.ts', 2, 'native device authorization and detail-exit focus'],
  ['src/renderer/src/hooks/useQueuedCanvasHandovers.ts', 1, 'queued canvas handover record persistence and recovery'],
  ['src/renderer/src/hooks/useResizeObserver.ts', 1, 'native ResizeObserver registrations and teardown'],
  ['src/renderer/src/hooks/useReturnFocusAfterExit.ts', 1, 'post-animation DOM focus restoration'],
  ['src/renderer/src/hooks/useRightBookmarks.ts', 3, 'scoped browser bookmarks snapshots and persistence'],
  ['src/renderer/src/hooks/useRightBrowserHistoryRetention.ts', 1, 'native history-entry retention for browser tabs'],
  ['src/renderer/src/hooks/useRightPanelPublication.ts', 2, 'right panel backing-file registry and workspace pin publication'],
  ['src/renderer/src/hooks/useRightPinRequests.ts', 1, 'workspace pin request subscription'],
  ['src/renderer/src/hooks/useRightSessionArchiveLifecycle.ts', 2, 'archived session backing-file flush and guest disposal'],
  ['src/renderer/src/hooks/useRightTurnReviewRequest.ts', 1, 'scoped right-panel review request consumption'],
  ['src/renderer/src/hooks/useRightWorkspaceFileClose.ts', 1, 'workspace file-close prepare and rollback registration'],
  ['src/renderer/src/hooks/useRightWorkspaceFileRequest.ts', 2, 'file route acknowledgement retries and cancellation'],
  ['src/renderer/src/hooks/useRightWorkspacePersistence.ts', 3, 'workspace layout hydration and scoped write recovery'],
  ['src/renderer/src/hooks/useRoutingCooldownRefresh.ts', 1, 'worker routing cooldown timer cancellation'],
  ['src/renderer/src/hooks/useRuntimeAvailability.ts', 1, 'runtime native availability queries and events'],
  ['src/renderer/src/hooks/useScheduledAnimationFrame.ts', 1, 'replaceable event animation frame cancellation'],
  ['src/renderer/src/hooks/useScheduledTimeout.ts', 1, 'user-triggered timeout cancellation'],
  ['src/renderer/src/hooks/useSchedulerOverviewVisibility.ts', 2, 'overview intersection observation and seen markers'],
  ['src/renderer/src/hooks/useSessionReminderList.ts', 1, 'native session reminder reads and change subscriptions'],
  ['src/renderer/src/hooks/useSettingsItemFocus.ts', 1, 'lazy settings target lookup and highlight timer teardown'],
  ['src/renderer/src/hooks/useTimeoutAfter.ts', 1, 'declarative one-shot timer registration and cleanup'],
  ['src/renderer/src/hooks/useWorkspaceFile.ts', 1, 'workspace configuration snapshot and versioned native writes'],
  ['src/renderer/src/hooks/useWorkspaceFormFocus.ts', 1, 'native workspace form focus scheduling and restoration'],
  ['src/renderer/src/hooks/useWorkspaceReorderGesture.ts', 2, 'native workspace reorder pointer capture and cleanup'],
  ['src/renderer/src/hooks/useWorkspaceTreeDirectories.ts', 4, 'scoped native directory cache, watches and pending reads'],
  ['src/renderer/src/hooks/useWorktreePreparationResource.ts', 1, 'scoped native worktree configuration and repository requests'],
  ['src/renderer/src/keybindings/KeybindingHost.tsx', 4, 'window keyboard listener and overlay registration'],
  ['src/renderer/src/keybindings/findSurface.ts', 1, 'focus-driven native find surface and event registration'],
  ['src/renderer/src/longtaskDiag.ts', 1, 'renderer long-task diagnostic context publication'],
  ['src/renderer/src/mobile/useHashDeepLink.ts', 1, 'URL hash reconciliation when the native session snapshot arrives'],
  ['src/renderer/src/mobile/useMobileNavigation.ts', 1, 'mobile navigation stack localStorage persistence'],
  ['src/renderer/src/onboarding/useSetupProgressRecord.ts', 1, 'onboarding record persistence across workspace hydration'],
  ['src/renderer/src/panels/domainExtensionResources.ts', 2, 'native domain extension token and iframe presentation resources'],
  ['src/renderer/src/panels/schedulerReplyRead.ts', 1, 'persisted scheduler reply watermarks for visible workspaces'],
  ['src/renderer/src/sessionViewLru.ts', 3, 'session view keepalive registry reconciliation'],
  ['src/renderer/src/settingsPanelAcknowledgements.ts', 2, 'native settings-panel open and close readiness acknowledgements'],
  ['src/renderer/src/sidebarPreferences.ts', 1, 'one-time local width preference migration'],
  ['src/renderer/src/terminal/useTerminalSession.ts', 2, 'native xterm allocation, PTY stream, scan cleanup and geometry lifecycle'],
  ['src/renderer/src/theme.ts', 1, 'committed editing preview through the renderer theme service'],
  ['src/renderer/src/tips.ts', 1, 'window error tip source publication and repeat suppression'],
  ['src/renderer/src/useWorkspaceMaterial.ts', 1, 'global workspace material resolver and DOM attribute teardown'],
  ['src/renderer/src/workspaceFileCloseBridge.ts', 1, 'native workspace close transaction, IPC and lock teardown']
];
const effectOwners = new Map(effectOwnerEntries.map(([source, limit]) => [source, limit]));

function* sourceFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(file);
    else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name)) yield file;
  }
}

const reactModule = node => node && ts.isStringLiteralLike(node) && node.text === 'react';
const nameText = node => node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : undefined;

function isReactEffect(checker, symbol) {
  const original = symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
  return original?.getName() === 'useEffect' && original.declarations?.some(declaration =>
    /\/node_modules\/@types\/react\//.test(declaration.getSourceFile().fileName.replaceAll('\\', '/')));
}

// CommonJS require() returns any, so its local bindings need a syntactic check.
function isRequiredReact(checker, expression, seen = new Set()) {
  if (!expression) return false;
  const value = ts.skipOuterExpressions(expression);
  if (ts.isCallExpression(value)) {
    return ts.isIdentifier(value.expression) && value.expression.text === 'require' &&
      reactModule(value.arguments[0]);
  }
  if (!ts.isIdentifier(value)) return false;
  const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (!declaration || !ts.isVariableDeclaration(declaration) || seen.has(declaration)) return false;
  seen.add(declaration);
  return isRequiredReact(checker, declaration.initializer, seen);
}

function effectSites(file, checker) {
  const sites = [];
  const imports = [];
  const called = new Set();
  function visit(node) {
    if (ts.isImportSpecifier(node) && !node.isTypeOnly && !node.parent.parent.isTypeOnly) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (isReactEffect(checker, symbol) ||
          ((node.propertyName ?? node.name).text === 'useEffect' && reactModule(node.parent.parent.parent.moduleSpecifier))) {
        imports.push({ node, symbol });
      }
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && reactModule(node.moduleSpecifier)) {
      if (!node.exportClause || ts.isNamespaceExport(node.exportClause) ||
          node.exportClause.elements.some(specifier => !specifier.isTypeOnly &&
            ['default', 'useEffect'].includes((specifier.propertyName ?? specifier.name).text))) {
        sites.push(node);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = ts.skipOuterExpressions(node.expression);
      if (ts.isIdentifier(callee)) {
        const symbol = checker.getSymbolAtLocation(callee);
        if (isReactEffect(checker, symbol)) {
          sites.push(node);
          called.add(symbol);
        }
      }
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const property = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression;
      if (nameText(property) === 'useEffect' &&
          (isReactEffect(checker, checker.getTypeAtLocation(node.expression).getProperty('useEffect')) ||
            isRequiredReact(checker, node.expression))) {
        sites.push(node);
      }
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) &&
        nameText(node.propertyName ?? node.name) === 'useEffect') {
      const declaration = node.parent.parent;
      if (isReactEffect(checker, checker.getTypeAtLocation(node.parent).getProperty('useEffect')) ||
          (ts.isVariableDeclaration(declaration) && isRequiredReact(checker, declaration.initializer))) {
        sites.push(node);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  for (const { node, symbol } of imports) {
    if (!called.has(symbol)) sites.push(node);
  }
  return sites.map(node => file.getLineAndCharacterOfPosition(node.getStart(file)))
    .sort((a, b) => a.line - b.line || a.character - b.character);
}

const fixture = path.join(root, 'test', 'renderer-use-effect-boundary.fixture.tsx');
const fixtureLines = [
  "import React, { useEffect as renamed, useState } from 'react';",
  "import * as Hooks from 'react';",
  "import type { useEffect as EffectType } from 'react';",
  "import { type useEffect as InlineEffectType } from 'react';",
  'renamed(() => {}); // blocked',
  'React.useEffect(() => {}); // blocked',
  "Hooks['useEffect'](() => {}); // blocked",
  'const alias = React;',
  'const { useEffect: extracted } = alias; // blocked',
  "export { useEffect as forwarded } from 'react'; // blocked",
  "export type { useEffect as ForwardedType } from 'react';",
  "export * from 'react'; // blocked",
  "const required = require('react');",
  'required.useEffect(() => {}); // blocked',
  "const { useEffect: requiredEffect } = require('react'); // blocked",
  "const load = async () => (await import('react')).useEffect(() => {}); // blocked",
  "import { useEffect as passedAround } from 'react'; // blocked",
  'const copy = passedAround;',
  'function shadowed(React: { useEffect: () => void }) { React.useEffect(); }',
  'const arbitrary = { useEffect: () => {} }; arbitrary.useEffect();',
  'const text = "React.useEffect()"; // useEffect()',
  'useState(false);',
  'export const view = <div />;'
];
const configFile = path.join(root, 'tsconfig.web.json');
const config = ts.readConfigFile(configFile, ts.sys.readFile);
assert.ifError(config.error);
const { options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
assert.deepEqual(errors, []);
const compilerOptions = { ...options, allowJs: true, incremental: false };
const host = ts.createCompilerHost(compilerOptions);
const getSourceFile = host.getSourceFile.bind(host);
host.getSourceFile = (file, languageVersion, ...rest) => path.normalize(file) === fixture
  ? ts.createSourceFile(file, fixtureLines.join('\n'), languageVersion, true)
  : getSourceFile(file, languageVersion, ...rest);

const files = [...sourceFiles(renderer)].sort();
assert.ok(files.length > 0, 'renderer scan must find production source files');
const program = ts.createProgram([...files, fixture], compilerOptions, host);
const checker = program.getTypeChecker();
const expected = fixtureLines.flatMap((line, index) => line.endsWith('// blocked') ? [index + 1] : []);
assert.deepEqual(effectSites(program.getSourceFile(fixture), checker).map(site => site.line + 1), expected);

const violations = [];
let badFiles = 0;
for (const file of files) {
  const relative = path.relative(root, file).split(path.sep).join('/');
  const sites = effectSites(program.getSourceFile(file), checker);
  const limit = effectOwners.get(relative);
  if (limit !== undefined && sites.length <= limit) continue;
  if (sites.length) badFiles++;
  if (limit !== undefined) {
    violations.push(`${relative}: 登记了 ${limit} 处资源调用，发现 ${sites.length} 处`);
  } else {
    for (const { line, character } of sites) violations.push(`${relative}:${line + 1}:${character + 1}`);
  }
}

if (violations.length) {
  console.error(`renderer-use-effect-boundary: ${violations.length} 处违规，分布在 ${badFiles} 个文件。`);
  console.error('业务层直接使用 React.useEffect 会失败。将外部资源生命周期交给有明确职责的公共模块。');
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`renderer-use-effect-boundary: 0 处违规，${files.length} 个文件通过，${effectOwners.size} 个基础设施文件可直接调用。`);
}
