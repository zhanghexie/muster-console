import { invokeChannels } from '../../shared/ipcRequests';

/** Transport restrictions enforced at the common dispatch boundary, including nested calls. */
const WEB_DENIED = new Set([
  'workspaces:pickDir', 'app:quit', 'app:pickWallpaper',
  'shell:openPath', 'fs:openBrowserPreview',
  invokeChannels['uiWidgets.receipt'], invokeChannels['uiWidgets.releaseReceipt'],
  'usage:summary', 'usage:llm-call', 'usage:harness-quotas'
]);
const WEB_DENIED_PREFIXES = ['browser:', 'desktopIndicator:', 'desktopSetup:', 'messaging:', 'mailPresentation:', 'extensionPublishing:', 'mobileRemote:', 'accountSync:', 'sshWorkspace:', 'uiWidget:guest-'];

export function isWebIpcAllowed(channel: string, args: readonly unknown[]): boolean {
  const effective = channel === 'git:invokeScoped' && typeof args[1] === 'string' ? `git:${args[1]}` : channel;
  // A web session has no WebContents for receipts. Widget copy/openUrl act
  // on the desktop clipboard/browser, while followups use the session itself.
  if (effective === invokeChannels['uiWidgets.action'] || effective === invokeChannels['uiWidgets.sessionAction']) {
    return (args[1] as { type?: unknown } | undefined)?.type === 'followup';
  }
  if (effective === 'workbench:panelPlacement' && (args[0] as { placement?: unknown } | undefined)?.placement === 'window') return false;
  return !WEB_DENIED.has(effective) && !WEB_DENIED_PREFIXES.some(prefix => effective.startsWith(prefix));
}
