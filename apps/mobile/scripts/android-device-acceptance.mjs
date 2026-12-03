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

function defaultTransport(output) {
  const id = output.match(/^\s*Active default network:[ \t]*(\d+|none)[ \t\r]*$/im)?.[1];
  if (!id || id === '0') return 'unknown';
  if (id.toLowerCase() === 'none') return 'offline';
  const identity = new RegExp(`(?:network\\{${id}\\}| - ${id}\\])`);
  const agent = output.split('\n').find(line => line.includes('NetworkAgentInfo') && identity.test(line));
  const field = agent?.match(/\bTransports:[ \t]+([\w|,+]+)/i)?.[1];
  if (!field) return 'unknown';
  const transports = new Set(field.toUpperCase().split(/[|,+]/));
  if (transports.has('VPN')) return 'vpn';
  if (transports.has('WIFI')) return 'wifi';
  if (transports.has('CELLULAR')) return 'cellular';
  if (transports.has('ETHERNET')) return 'ethernet';
  return 'other';
}

function foregroundService(output) {
  if (!/^ACTIVITY MANAGER SERVICES\b/m.test(output)) return null;
  const record = output.split(/\bServiceRecord\{/).find(line => line.split('\n', 1)[0].includes(service));
  if (!record) return false;
  const foreground = record.match(/\bisForeground=(true|false)\b/)?.[1];
  return foreground === undefined ? null : foreground === 'true';
}

function systemState({ connectivity, power, idle, saver, services, battery }) {
  const wakefulness = power.match(/\bmWakefulness=(Awake|Dreaming|Dozing|Asleep)\b/)?.[1];
  const powerInputs = [...battery.matchAll(/^\s*(?:AC|USB|Wireless|Dock) powered: (true|false)\s*$/gm)];
  return {
    defaultTransport: defaultTransport(connectivity),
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
  const power = await read('dumpsys', '-t', '2', 'power');
  const idle = await read('cmd', 'deviceidle', 'get', 'deep');
  const saver = await read('settings', 'get', 'global', 'low_power');
  const services = await read('dumpsys', '-t', '2', 'activity', 'services', app);
  const battery = await read('dumpsys', '-t', '2', 'battery');
  return {
    format: 1, phase: options.phase, startedAt, finishedAt: now().toISOString(),
    desktopCommit: options['desktop-commit'].toLowerCase(), apk: { ...apk, versionCode }, apiLevel, pageSizeBytes,
    system: systemState({ connectivity, power, idle, saver, services, battery }),
    operatorReported: { freshReply: options.reply ?? 'unchecked', vpn: options.vpn ?? 'unchecked' },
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
