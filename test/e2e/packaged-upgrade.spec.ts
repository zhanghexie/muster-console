import fs from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { expect, test } from '@playwright/test';

const fixture = process.env.MUSTER_UPGRADE_FIXTURE;

test('downloads a GitHub release and runs the upgraded packaged app', async () => {
  test.skip(!fixture, 'Build the two installers with scripts/test-packaged-upgrade.mjs');
  const { kind, executable, report, cache } = JSON.parse(fixture!) as {
    kind: 'mac' | 'appimage' | 'deb'; executable: string; report: string; cache: string;
  };
  const display = process.env.XDG_SESSION_TYPE;
  const linuxArgs = ['--no-sandbox', ...(display ? [`--ozone-platform=${display}`] : [])];
  // A headless VM has no graphical authorization agent. Run its deb fixture as
  // root so DebUpdater still exercises the real package manager and restart.
  const command = kind === 'deb' ? 'sudo' : executable;
  const args = kind === 'deb'
    ? ['-n', 'env', `XDG_CACHE_HOME=${cache}`, ...['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE']
      .filter(key => process.env[key]).map(key => `${key}=${process.env[key]}`), executable, ...linuxArgs]
    : kind === 'appimage' ? linuxArgs : [];
  const child = spawn(command, args, {
    stdio: 'inherit',
    env: { ...process.env, XDG_CACHE_HOME: cache, APPIMAGE_EXTRACT_AND_RUN: '1' }
  });
  let launchFailure: Error | undefined;
  child.on('error', error => { launchFailure = error; });
  type Record = { phase: string; version: string; error?: string };
  const records = (): Record[] => {
    if (launchFailure) throw launchFailure;
    if (!fs.existsSync(report)) {
      if (child.exitCode != null) throw new Error(`Packaged baseline exited (${child.exitCode}) before starting`);
      return [];
    }
    const lines = fs.readFileSync(report, 'utf8').split('\n').slice(0, -1);
    const events = lines.filter(Boolean).map(line => JSON.parse(line) as Record);
    const failed = events.find(event => event.phase === 'failed');
    if (failed) throw new Error(failed.error);
    return events;
  };
  try {
    await expect.poll(() => records().some(event => event.phase === 'restarted' && event.version === '1.0.1'), {
      timeout: 90_000
    }).toBe(true);
    expect(records().map(event => [event.phase, event.version])).toEqual([
      ['started', '1.0.0'], ['downloaded', '1.0.0'], ['restarted', '1.0.1']
    ]);
    if (kind === 'deb') {
      expect(execFileSync('/usr/bin/dpkg-query', ['--showformat=${Version}', '--show', 'muster-console'], { encoding: 'utf8' })).toMatch(/^1\.0\.1(?:-\S+)?$/);
    }
  } finally {
    if (child.exitCode == null) child.kill();
  }
});
