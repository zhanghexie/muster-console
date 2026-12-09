export function isNpmPackageName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value);
}

export type RuntimeNpmAction = 'install' | 'update';
export type RuntimeNpmIssueCode =
  | 'npmMissing' | 'offline' | 'registry' | 'location' | 'external' | 'conflict'
  | 'permission' | 'windowsPath' | 'busy' | 'changed' | 'command' | 'verification' | 'cleanup';

export interface RuntimeNpmIssue {
  code: RuntimeNpmIssueCode;
  detail?: string;
}

export interface RuntimeNpmStatus {
  installed: 'yes' | 'no' | 'unknown';
  installedVersion?: string;
  latestVersion?: string;
  location?: { kind: 'global' | 'external'; path: string };
  action?: RuntimeNpmAction | 'current' | 'newer';
  localIssue?: RuntimeNpmIssue;
  latestIssue?: RuntimeNpmIssue;
  needsPath?: boolean;
  missingLauncher?: boolean;
}

export interface RuntimeNpmRequest {
  id: string;
  action: RuntimeNpmAction;
  version: string;
  prefix: string;
}

export interface RuntimeNpmOperation {
  action: RuntimeNpmAction;
  phase: 'checking' | 'running' | 'verifying' | 'succeeded' | 'failed';
  output: string;
  issue?: RuntimeNpmIssue;
}

export interface RuntimeNpmSnapshot {
  status?: RuntimeNpmStatus;
  operation?: RuntimeNpmOperation;
}

export interface RuntimeNpmProgress extends RuntimeNpmSnapshot {
  id: string;
  operation: RuntimeNpmOperation;
}
