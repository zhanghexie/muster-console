import fs from 'node:fs';
import path from 'node:path';

function fileIdentity(candidate: string): string | undefined {
  if (!path.isAbsolute(candidate)) return;
  try {
    const canonical = fs.realpathSync.native(candidate);
    const info = fs.statSync(canonical, { bigint: true });
    if (info.isFile()) return JSON.stringify([canonical, String(info.dev), String(info.ino)]);
  } catch {
    // Missing files and inaccessible paths are outside the grant.
  }
}

/** Pin the exact documents announced for this turn, not their containing directories. */
export function grantCliInstructionReads(paths: readonly string[]): (candidate: string) => boolean {
  const grants = new Set(paths.map(fileIdentity).filter((identity): identity is string => !!identity));
  return candidate => {
    const identity = fileIdentity(candidate);
    return identity !== undefined && grants.has(identity);
  };
}
