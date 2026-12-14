// Native adapters emit only measurements and fixed role names, never argv or titles.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const names = {
  win32: ['musterconsole.exe', 'metaagent.exe', 'electron.exe'],
  darwin: ['muster console', 'musterconsole', 'electron', 'metaagent'],
  linux: ['muster-console', 'musterconsole', 'electron', 'metaagent']
};

function native(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', timeout: 15000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch {
    if (command === 'lsof') throw new Error('No listener available or lsof failed. Check PID, install lsof or supply the verified port.');
    throw new Error(command + ' failed. Check process permissions and install ps (procps on Linux) or enable PowerShell/CIM on Windows.');
  }
}

export function cpuMilliseconds(value) {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(value);
  if (!m) throw new Error('Unsupported ps CPU time format');
  return (((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000;
}

function unixRows(platform, run) {
  if (!['darwin', 'linux'].includes(platform)) throw new Error('Unsupported platform');
  const output = run('ps', ['-ww', platform === 'darwin' ? '-axo' : '-eo', 'pid=,ppid=,lstart=,time=,rss=,comm=']);
  return output.split('\n').flatMap(line => {
    if (!line.trim()) return [];
    const m = /^\s*(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(\S+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) throw new Error('Cannot parse ps output. Check lstart/time/rss support.');
    return [{ pid: Number(m[1]), parentPid: Number(m[2]), started: m[3], cpuMs: cpuMilliseconds(m[4]),
      rssBytes: Number(m[5]) * 1024, name: m[6].split('/').at(-1).toLowerCase() }];
  });
}

// Read only the selected tree's flags. Never persist or print the command line.
function flagsFor(rows, run) {
  const flags = new Map();
  if (!rows.length) return flags;
  const output = run('ps', ['-ww', '-p', rows.map(row => row.pid).join(','), '-o', 'pid=,args=']);
  for (const line of output.split('\n')) {
    const pid = Number(/^\s*(\d+)/.exec(line)?.[1]);
    if (!pid) continue;
    const role = /(?:^|\s)--type=([\w-]+)/.exec(line)?.[1];
    const port = Number(/(?:^|\s)--remote-debugging-port=(\d+)(?:\s|$)/.exec(line)?.[1]);
    flags.set(pid, { role, port, asNode: /(?:^|\s)--(?:run-as-node|ms-enable-electron-run-as-node)\b/.test(line) });
  }
  return flags;
}

function powershell(script, run) {
  const result = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', fileURLToPath(new URL(script, import.meta.url))]);
  const data = JSON.parse(result.trim() || '[]');
  return Array.isArray(data) ? data : [data];
}

// Electron can set port 0 after launch, so argv alone cannot find its listener.
// Only inspect sockets of an explicitly selected main process in that case.
export function portsForPid(pid, platform = process.platform, run = native) {
  const first = processTree(pid, platform, run)[0];
  const candidates = [];
  if (platform === 'win32') {
    candidates.push(...powershell('./discover-ports.ps1', run).filter(item => item.pid === pid));
  } else {
    const sockets = run('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn']);
    for (const line of sockets.split('\n')) {
      const m = /^n(?:127\.0\.0\.1|\*):(\d+)$/.exec(line);
      if (m) candidates.push({ pid, port: Number(m[1]) });
    }
  }
  if (processTree(pid, platform, run)[0].started !== first.started) throw new Error('Root PID was reused during discovery');
  return candidates;
}

export function discoverCandidates(platform = process.platform, run = native) {
  if (platform === 'win32') return powershell('./discover-ports.ps1', run);
  const rows = unixRows(platform, run).filter(row => names[platform].includes(row.name));
  const flags = flagsFor(rows, run);
  return rows.flatMap(({ pid }) => {
    const item = flags.get(pid);
    return item?.port && item.port <= 65535 && !item.role && !item.asNode ? [{ pid, port: item.port }] : [];
  });
}

export function processTree(rootPid, platform = process.platform, run = native) {
  if (!Number.isSafeInteger(rootPid) || rootPid < 1) throw new Error('Invalid root PID');
  const all = platform === 'win32' ? powershell('./process-snapshot.ps1', run) : unixRows(platform, run);
  const root = all.find(r => r.pid === rootPid);
  if (!root || !names[platform].includes(root.name.toLowerCase())) throw new Error('Target exited or is not a Muster/Electron process');
  const children = new Map();
  for (const row of all) {
    if (!children.has(row.parentPid)) children.set(row.parentPid, []);
    children.get(row.parentPid).push(row);
  }
  const rows = [root], seen = new Set([rootPid]);
  for (const row of rows) {
    for (const child of children.get(row.pid) ?? []) {
      if (!seen.has(child.pid)) { rows.push(child); seen.add(child.pid); }
    }
  }
  const flags = platform === 'win32' ? null : flagsFor(rows, run);
  const main = flags ? flags.get(rootPid) : root;
  if (!main || main.role || main.asNode || main.denied) throw new Error('Cannot verify main process. Check PID and command-line permissions.');
  return rows.map(row => {
    const { pid, parentPid, started, rssBytes, cpuMs } = row;
    if (!started || ![rssBytes, cpuMs].every(n => Number.isFinite(n) && n >= 0)) throw new Error('Process measurements unavailable');
    const role = (flags ? flags.get(pid) : row)?.role;
    return { pid, parentPid, started, cpuMs, rssBytes, privateBytes: row.privateBytes ?? null,
      role: pid === rootPid ? 'main' : ['renderer', 'gpu-process', 'utility', 'zygote'].includes(role) ? role : 'child' };
  });
}

export function sample(rows, elapsedMs, previous, cores) {
  const root = rows[0], prior = previous?.processes[0];
  if (prior && (root.pid !== prior.pid || root.started !== prior.started)) throw new Error('Root PID was reused');
  const last = new Map(previous?.processes.map(r => [r.pid, r]));
  const processes = rows.map(row => {
    const old = last.get(row.pid);
    const corePercent = old && old.started === row.started && elapsedMs > previous.elapsedMs && row.cpuMs >= old.cpuMs
      ? (row.cpuMs - old.cpuMs) / (elapsedMs - previous.elapsedMs) * 100 : null;
    return { ...row, corePercent, machinePercent: corePercent === null ? null : corePercent / cores };
  });
  return { elapsedMs, processes, summedRssBytes: rows.reduce((sum, row) => sum + row.rssBytes, 0) };
}
