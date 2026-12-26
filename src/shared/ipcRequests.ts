import type { TurnChangeTarget } from './turnChanges';

// Explicit renderer method → host channel. This table names requests, never
// grants access. The preload allowlist and host caller checks remain separate.
export const invokeChannels = {
  'turnChanges.list': 'turnChanges:list',
  'turnChanges.diff': 'turnChanges:diff',
  'turnChanges.revert': 'turnChanges:revert',
  'extensionCenter.list': 'extensionCenter:list',
  'extensionCenter.install': 'extensionCenter:install',
  'extensionCenter.uninstall': 'extensionCenter:uninstall',
  'runtimes.preflight': 'runtimes:preflight',
  'agentSession.claudeStatus': 'claude:status',
  'workspaceFile.getForWorkspace': 'workspaceFile:get-for-workspace',
  'chat.sessionsList': 'chat:sessions:list',
  'chat.sessionOpen': 'chat:session:open',
  'chat.sessionRename': 'chat:session:rename',
  'chat.sessionDelete': 'chat:session:delete',
  'uiWidgets.list': 'uiWidget:list',
  'uiWidgets.read': 'uiWidget:read',
  'uiWidgets.save': 'uiWidget:save',
  'uiWidgets.action': 'uiWidget:action',
  'uiWidgets.sessionAction': 'uiWidget:session-action',
  'uiWidgets.receipt': 'uiWidget:receipt',
  'uiWidgets.releaseReceipt': 'uiWidget:release-receipt'
} as const;

export function turnDiffPayload(target: TurnChangeTarget, file: string) {
  return { target, file };
}

export function extensionPackagePayload(packageKey: string) {
  return { packageKey };
}

// An undefined array slot becomes null in JSON. Apply the desktop default first.
export function extensionRefreshFlag(force = false) {
  return force;
}

export function preflightPayload(id?: string) {
  return id ? { id } : {};
}
