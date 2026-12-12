// Synthetic OS snapshots. No real processes or application data are read here.
import assert from 'node:assert/strict';
import { cpuMilliseconds, discoverCandidates, portsForPid, processTree, sample } from '../.agents/skills/perf-trace/scripts/process-tree.mjs';

assert.equal(cpuMilliseconds('01:02.25'), 62250);
assert.equal(cpuMilliseconds('1-02:03:04'), 93784000);
assert.equal(cpuMilliseconds('131:04.25'), 7864250);
assert.throws(() => cpuMilliseconds('unknown'));
const flags = '50 app --remote-debugging-port=9876 secret\n51 helper --type=renderer\n52 helper --type=gpu-process';
for (const platform of ['darwin', 'linux']) {
  const exe = platform === 'darwin' ? '/Applications/Muster Console.app/Contents/MacOS/Muster Console' : 'muster-console';
  const list = [[50, 1, exe], [51, 50, 'helper'], [52, 51, 'helper'], [53, 1, 'unrelated']]
    .map(([pid, parent, name]) => pid + ' ' + parent + ' Mon Jan  5 13:20:30 2026 00:02:03 1024 ' + name).join('\n');
  const run = (cmd, args) => {
    if (cmd === 'lsof') {
      assert.deepEqual(args.slice(0, 4), ['-nP', '-a', '-p', '50']);
      return 'p50\nf12\nn127.0.0.1:9876\nn10.0.0.1:6543\n';
    }
    assert.equal(cmd, 'ps');
    if (args.includes('-p')) {
      assert.ok(['50', '50,51,52'].includes(args[args.indexOf('-p') + 1]));
      return flags;
    }
    assert.ok(args.includes(platform === 'darwin' ? '-axo' : '-eo'));
    return list;
  };
  const rows = processTree(50, platform, run);
  assert.deepEqual(rows.map(r => r.role), ['main', 'renderer', 'gpu-process']);
  assert.equal(rows[0].rssBytes, 1048576);
  assert.ok(!JSON.stringify(rows).includes('secret'));
  assert.deepEqual(discoverCandidates(platform, run), [{ pid: 50, port: 9876 }]);
  assert.deepEqual(portsForPid(50, platform, run), [{ pid: 50, port: 9876 }]);
  assert.throws(() => processTree(53, platform, run), /not a Muster/);
  assert.throws(() => processTree(50, platform, (_, args) => args.includes('-p') ? '50 app --type=renderer' : list), /verify main/);
  assert.throws(() => processTree(50, platform, () => 'malformed'), /parse/);
  assert.throws(() => portsForPid(50, platform, (cmd, args) => {
    if (cmd === 'lsof') throw new Error('lsof unavailable');
    return run(cmd, args);
  }), /unavailable/);
}
const root = { name: 'MusterConsole.exe', pid: 5, parentPid: 1, cpuMs: 1, rssBytes: 2048, privateBytes: 2345, started: '1' };
const run = (cmd, args) => {
  assert.equal(cmd, 'powershell.exe');
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-File']);
  return JSON.stringify(args.at(-1).endsWith('discover-ports.ps1') ? { pid: 5, port: 9876 } : root);
};
const rows = processTree(5, 'win32', run);
assert.equal(rows[0].privateBytes, 2345);
assert.deepEqual(portsForPid(5, 'win32', run), [{ pid: 5, port: 9876 }]);
for (const change of [{ denied: true }, { role: 'utility' }, { asNode: true }, { name: 'other.exe' }, { cpuMs: null }]) {
  assert.throws(() => processTree(5, 'win32', () => JSON.stringify({ ...root, ...change })));
}
const first = sample(rows, 100, null, 4);
assert.equal(first.processes[0].corePercent, null);
const next = sample([{ ...rows[0], cpuMs: 1501 }], 1100, first, 4);
assert.equal(next.processes[0].corePercent, 150);
assert.equal(next.processes[0].machinePercent, 37.5);
assert.throws(() => sample([{ ...rows[0], started: '2' }], 2100, next, 4), /reused/);
assert.throws(() => processTree(5, 'freebsd'), /Unsupported/);
console.log('Process adapters, PID identity, permissions, listener scope, CPU and RSS passed');
