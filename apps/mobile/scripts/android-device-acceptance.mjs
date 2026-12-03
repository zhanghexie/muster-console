import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const exec = promisify(execFile);
const app = 'com.muster.mobile';
const service = 'expo.modules.musterremoteconnection.RemoteConnectionService';
const apkHash = /^[a-f0-9]{64}$/i;
const phases = ['baseline', 'cellular', 'locked', 'recovered', 'cold-offline', 'update-before', 'update-after'];
const replyStates = ['received', 'missed', 'unchecked'];
const vpnStates = ['off', 'on', 'unchecked'];

const usage = 'Usage: node scripts/android-device-acceptance.mjs --apk APK_PATH --desktop-commit GIT_SHA\n' +
  '  --phase baseline|cellular|locked|recovered|cold-offline|update-before|update-after\n' +
  '  [--reply received|missed|unchecked]\n' +
  '  [--vpn off|on|unchecked] [--serial ADB_SERIAL] [--adb ADB_PATH] [--adb-port PORT]';

function versionNumber(value) {
  const number = Number(value);
  return /^\d+$/.test(value ?? '') && Number.isSafeInteger(number) && number > 0 ? number : null;
}

function networkTransports(output) {
  const field = output?.match(/\bTransports:[ \t]+(\w+(?:[|,+]\w+)*)(?=[ \t\]]|$)/i)?.[1];
  return field?.toUpperCase().split(/[|,+]/) ?? null;
}

function defaultTransport(transports) {
  if (!transports) return 'unknown';
  if (transports.includes('VPN')) return 'vpn';
  if (transports.includes('WIFI')) return 'wifi';
  if (transports.includes('CELLULAR')) return 'cellular';
  if (transports.includes('ETHERNET')) return 'ethernet';
  return 'other';
}

function currentNetworkAgents(output) {
  const lines = output.split(/\r?\n/);
  const start = lines.findIndex(line => line.trim() === 'Current Networks:');
  if (start === -1) return null;

  const indent = lines[start].match(/^[ \t]*/)[0];
  const childIndent = indent + '  ';
  const remaining = lines.slice(start + 1).filter(line => line.trim());
  const end = remaining.findIndex(line => !line.startsWith(childIndent));
  // Require the next ConnectivityService section to distinguish a complete list from a partial dump.
  if (end === -1 || !remaining[end].startsWith(indent) ||
      !/^(?:Status for known UIDs:|Restrict background: (?:true|false)|Network Requests:)[ \t]*$/.test(remaining[end].slice(indent.length))) {
    return null;
  }

  const agents = [];
  for (const line of remaining.slice(0, end)) {
    const directChild = line.slice(childIndent.length);
    if (/^[ \t]/.test(directChild)) continue;
    const identity = directChild.match(/^NetworkAgentInfo(?:\{.*?\bnetwork\{(\d+)\}| \[[^\]]+ - (\d+)\])/);
    const capabilities = directChild.match(/\bnc\{(\[.*\])\}/)?.[1];
    const transports = networkTransports(capabilities);
    if (!identity || !transports) return null;
    agents.push({ id: identity[1] ?? identity[2], transports });
  }
  return agents;
}

function connectivityState(output) {
  const id = output.match(/^[ \t]*Active default network:[ \t]*(\d+|none)[ \t\r]*$/im)?.[1]?.toLowerCase();
  const offline = id === 'none';
  const agents = currentNetworkAgents(output);
  const active = id !== '0' ? agents?.find(agent => agent.id === id) : undefined;
  const complete = agents !== null && (offline || Boolean(active));
  let transports = active?.transports;
  if (!active && id && !offline && id !== '0') {
    const identity = new RegExp(`(?:network\\{${id}\\}| - ${id}\\])`);
    const legacyAgent = output.split('\n').find(line => line.includes('NetworkAgentInfo') && identity.test(line));
    transports = networkTransports(legacyAgent);
  }
  return {
    defaultTransport: offline ? 'offline' : defaultTransport(transports),
    vpnNetworkPresent: complete ? agents.some(agent => agent.transports.includes('VPN')) : null,
    nonCellularNetworkPresent: complete ? agents.some(agent => agent.transports.some(transport => transport !== 'CELLULAR')) : null,
  };
}

function wifiEnabled(output) {
  const status = output.trimStart().split(/\r?\n/, 1)[0].trimEnd();
  if (status === 'Wifi is enabled') return true;
  if (status === 'Wifi is disabled') return false;
  return null;
}

function adbReversePresent(output) {
  if (output == null || /^[ \t]*(?:adb:|error:|usage:|unknown command\b|not supported\b|permission deni(?:al|ed)\b)/im.test(output)) return null;
  return output.trim().length !== 0;
}

function cellularIsolation(system, reportedVpn) {
  const alternateRouteSignals = [system.wifiEnabled, system.vpnNetworkPresent,
    system.nonCellularNetworkPresent, system.adbReversePresent];
  if ((system.defaultTransport !== 'unknown' && system.defaultTransport !== 'cellular') ||
      reportedVpn === 'on' || alternateRouteSignals.includes(true)) return 'not-met';
  if (system.defaultTransport === 'unknown' || reportedVpn !== 'off' || alternateRouteSignals.includes(null)) return 'unknown';
  return 'met';
}

function foregroundService(output) {
  if (!/^ACTIVITY MANAGER SERVICES\b/m.test(output)) return null;
  const record = output.split(/\bServiceRecord\{/).find(line => line.split('\n', 1)[0].includes(service));
  if (!record) return false;
  const foreground = record.match(/\bisForeground=(true|false)\b/)?.[1];
  return foreground === undefined ? null : foreground === 'true';
}

function systemState({ connectivity, wifi, reverse, power, idle, saver, services, battery }) {
  const wakefulness = power.match(/\bmWakefulness=(Awake|Dreaming|Dozing|Asleep)\b/)?.[1];
  const powerInputs = [...battery.matchAll(/^\s*(?:AC|USB|Wireless|Dock) powered: (true|false)\s*$/gm)];
  return {
    ...connectivityState(connectivity),
    wifiEnabled: wifiEnabled(wifi),
    adbReversePresent: adbReversePresent(reverse),
    wakefulness: wakefulness?.toLowerCase() ?? 'unknown',
    deepIdle: /^(?:ACTIVE|INACTIVE|IDLE_PENDING|SENSING|LOCATING|IDLE|IDLE_MAINTENANCE|QUICK_DOZE_DELAY)$/.test(idle) ? idle : 'unknown',
    batterySaver: saver === '1' ? true : saver === '0' ? false : null,
    externalPower: powerInputs.length ? powerInputs.some(([, value]) => value === 'true') : null,
    remoteServiceForeground: foregroundService(services),
  };
}

export async function collectEvidence({ adb, options, expected, now = () => new Date() }) {
  const startedAt = now().toISOString();
  if (options.serial?.startsWith('emulator-') || await adb(['get-state']) !== 'device') {
    throw new Error('Connect and authorize the physical Android phone in ADB before collecting evidence.');
  }
  const kernelQemu = await adb(['shell', 'getprop', 'ro.kernel.qemu']);
  const bootQemu = await adb(['shell', 'getprop', 'ro.boot.qemu']);
  const apiLevel = versionNumber(await adb(['shell', 'getprop', 'ro.build.version.sdk']));
  if (kernelQemu === '1' || bootQemu === '1' || kernelQemu === undefined || bootQemu === undefined || !apiLevel) {
    throw new Error('This evidence run requires a physical Android phone that ADB can fully query.');
  }

  const install = await adb(['shell', 'pm', 'path', app]);
  const paths = install?.split(/\r?\n/);
  const installedPath = paths?.length === 1 && paths[0].match(/^package:(\/(?:[\w@=+.~-]+\/)+[\w@=+.~-]+\.apk)$/)?.[1];
  if (!installedPath || installedPath.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Install the complete direct APK to measure its identity with this command.');
  }
  const digestOutput = await adb(['shell', 'sha256sum', installedPath]);
  const installed = digestOutput?.split(/[ \t]/, 1)[0];
  if (!apkHash.test(installed ?? '')) {
    throw new Error('ADB could not verify the installed APK bytes on this phone.');
  }
  const apk = { expected, installed: installed.toLowerCase(), matches: expected === installed.toLowerCase() };
  if (!apk.matches) throw new Error('The installed APK differs from the supplied candidate APK.');

  const read = async (...args) => await adb(['shell', ...args]) ?? '';
  const pageSizeBytes = versionNumber(await read('getconf', 'PAGE_SIZE'));
  const packageDump = await read('dumpsys', '-t', '2', 'package', app);
  const versionCode = versionNumber(packageDump.match(/^\s*versionCode=(\d+)/m)?.[1]);
  const connectivity = await read('dumpsys', '-t', '2', 'connectivity');
  const wifi = await read('cmd', 'wifi', 'status');
  const reverse = await adb(['reverse', '--list']);
  const power = await read('dumpsys', '-t', '2', 'power');
  const idle = await read('cmd', 'deviceidle', 'get', 'deep');
  const saver = await read('settings', 'get', 'global', 'low_power');
  const services = await read('dumpsys', '-t', '2', 'activity', 'services', app);
  const battery = await read('dumpsys', '-t', '2', 'battery');
  const system = systemState({ connectivity, wifi, reverse, power, idle, saver, services, battery });
  const operatorReported = { freshReply: options.reply ?? 'unchecked', vpn: options.vpn ?? 'unchecked' };
  return {
    format: 1, phase: options.phase, startedAt, finishedAt: now().toISOString(),
    desktopCommit: options['desktop-commit'].toLowerCase(), apk: { ...apk, versionCode }, apiLevel, pageSizeBytes,
    system, operatorReported,
    ...(options.phase === 'cellular' ? { cellularIsolation: cellularIsolation(system, operatorReported.vpn) } : {}),
  };
}

async function localApkHash(path) {
  try {
    if (!(await stat(path)).isFile()) throw new Error();
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    return hash.digest('hex');
  } catch {
    throw new Error('The candidate APK could not be read.');
  }
}

async function main(args) {
  const strings = ['apk', 'desktop-commit', 'phase', 'reply', 'vpn', 'serial', 'adb', 'adb-port'];
  const specs = Object.fromEntries(strings.map(name => [name, { type: 'string' }]));
  let options;
  try {
    ({ values: options } = parseArgs({ args, options: { ...specs, help: { type: 'boolean' } } }));
  } catch {
    throw new Error(usage);
  }
  if (options.help) {
    process.stdout.write(usage + '\n');
    return;
  }
  const port = versionNumber(options['adb-port']);
  if (!options.apk || !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(options['desktop-commit'] ?? '') ||
      !phases.includes(options.phase) || !replyStates.includes(options.reply ?? 'unchecked') ||
      !vpnStates.includes(options.vpn ?? 'unchecked') || options.serial === '' ||
      (options['adb-port'] !== undefined && (port === null || port > 65535))) {
    throw new Error(usage);
  }
  const expected = await localApkHash(options.apk);
  const target = options.serial ? ['-s', options.serial] : ['-d'];
  const server = port === null ? [] : ['-P', String(port)];
  const adb = async args => {
    try {
      const { stdout } = await exec(options.adb ?? 'adb', [...server, ...target, ...args], {
        encoding: 'utf8', timeout: 6000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
      });
      return stdout.trim();
    } catch {
      return undefined;
    }
  };
  process.stdout.write(JSON.stringify(await collectEvidence({ adb, options, expected })) + '\n');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  });
}
