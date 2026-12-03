import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectEvidence } from './android-device-acceptance.mjs';

const apkPath = '/data/app/~~fixture-private-install/com.muster.mobile-n0N7==/base.apk';
const expected = '2'.repeat(64);
const options = {
  phase: 'locked',
  serial: 'fake-private-device-serial',
  'desktop-commit': '3'.repeat(40),
  reply: 'received',
  vpn: 'off',
};

function network(id, transports, details = '') {
  return `NetworkAgentInfo{network{${id}}  handle{1}  lp{${details}}  nc{[ Transports: ${transports} Capabilities: INTERNET]}  factorySerialNumber=1}`;
}

function currentNetworks(records, after = '', boundary = 'Status for known UIDs:') {
  return 'Active default network: 101\n\nCurrent Networks:\n' +
    records.map(record => '  ' + record + '\n').join('') + '\n' + boundary + '\n' + after;
}

const cellularNetwork = network(101, 'CELLULAR', 'LinkAddresses: [10.12.13.14/24]');
const fixture = new Map([
  ['get-state', 'device'],
  ['shell getprop ro.kernel.qemu', ''],
  ['shell getprop ro.boot.qemu', ''],
  ['shell getprop ro.build.version.sdk', '35'],
  ['shell pm path com.muster.mobile', 'package:' + apkPath],
  ['shell sha256sum ' + apkPath, expected + '  ' + apkPath],
  ['shell getconf PAGE_SIZE', '16384'],
  ['shell dumpsys -t 2 package com.muster.mobile', '  versionCode=3 minSdk=26 targetSdk=36\n  installerPackageName=private-installer'],
  ['shell dumpsys -t 2 connectivity', currentNetworks([cellularNetwork])],
  ['shell cmd wifi status', 'Wifi is disabled\nWifi scanning is only available when wifi is enabled'],
  ['reverse --list', ''],
  ['shell dumpsys -t 2 power', '  mWakefulness=Asleep'],
  ['shell cmd deviceidle get deep', 'IDLE'],
  ['shell settings get global low_power', '1'],
  ['shell dumpsys -t 2 activity services com.muster.mobile',
    'ACTIVITY MANAGER SERVICES (dumpsys activity services)\n' +
    '  * ServiceRecord{abc123 u0 com.muster.mobile/expo.modules.musterremoteconnection.RemoteConnectionService}\n' +
    '    isForeground=true foregroundId=82 foregroundNoti=Notification(private-notification)\n'],
  ['shell dumpsys -t 2 battery', '  AC powered: false\n  USB powered: true\n  Wireless powered: false'],
]);

function fakeAdb(overrides = {}) {
  const calls = [];
  const commands = new Map([...fixture, ...Object.entries(overrides)]);
  return {
    calls,
    adb: async args => {
      const command = args.join(' ');
      assert.ok(commands.has(command), 'Acceptance must only issue recognized diagnostic reads: ' + command);
      calls.push(command);
      return commands.get(command);
    },
  };
}

test('collects exact verified APK and locked cellular evidence without exposing raw device or app information', async () => {
  const { adb, calls } = fakeAdb();
  const at = '2026-12-03T12:00:00.000Z';
  const report = await collectEvidence({ adb, options, expected, now: () => new Date(at) });
  assert.deepEqual(report, {
    format: 1, phase: 'locked', startedAt: at, finishedAt: at, desktopCommit: '3'.repeat(40),
    apk: { expected, installed: expected, matches: true, versionCode: 3 }, apiLevel: 35, pageSizeBytes: 16384,
    system: { defaultTransport: 'cellular', wifiEnabled: false, vpnNetworkPresent: false,
      nonCellularNetworkPresent: false, adbReversePresent: false, wakefulness: 'asleep', deepIdle: 'IDLE', batterySaver: true,
      externalPower: true, remoteServiceForeground: true },
    operatorReported: { freshReply: 'received', vpn: 'off' },
  });
  const json = JSON.stringify(report);
  for (const secret of [options.serial, apkPath, 'private-notification', 'private-installer', '10.12.13.14']) {
    assert.ok(!json.includes(secret));
  }
  assert.deepEqual(calls, [...fixture.keys()]);
});

test('treats unrecognized diagnostics and an unobserved reply as unknown', async () => {
  const { adb } = fakeAdb({
    'shell getconf PAGE_SIZE': 'unavailable',
    'shell dumpsys -t 2 connectivity': 'unknown OEM text with private details',
    'shell cmd wifi status': undefined,
    'reverse --list': undefined,
    'shell dumpsys -t 2 power': undefined,
    'shell cmd deviceidle get deep': 'Unknown command',
    'shell settings get global low_power': 'null',
    'shell dumpsys -t 2 activity services com.muster.mobile': 'ACTIVITY MANAGER SERVICES\n  (nothing)',
    'shell dumpsys -t 2 battery': 'no state',
  });
  const result = await collectEvidence({ adb, options: { ...options, phase: 'cold-offline', reply: undefined }, expected });
  assert.deepEqual(result.system, { defaultTransport: 'unknown', wifiEnabled: null, vpnNetworkPresent: null,
    nonCellularNetworkPresent: null, adbReversePresent: null, wakefulness: 'unknown', deepIdle: 'unknown',
    batterySaver: null, externalPower: null, remoteServiceForeground: false });
  assert.equal(result.operatorReported.freshReply, 'unchecked');
  assert.equal(result.pageSizeBytes, null);
});

test('records the measured 4 KiB page size when reported by the device', async () => {
  const { adb } = fakeAdb({ 'shell getconf PAGE_SIZE': '4096' });
  const result = await collectEvidence({ adb, options, expected });
  assert.equal(result.pageSizeBytes, 4096);
});

test('distinguishes a confirmed offline default network from a VPN transport', async () => {
  const offline = fakeAdb({ 'shell dumpsys -t 2 connectivity': 'Active default network: none' }).adb;
  const vpn = fakeAdb({ 'shell dumpsys -t 2 connectivity':
    'Active default network: 42\nNetworkAgentInfo [VPN () - 42] nc{[ Transports: WIFI|VPN Capabilities: INTERNET]}' }).adb;
  assert.equal((await collectEvidence({ adb: offline, options, expected })).system.defaultTransport, 'offline');
  assert.equal((await collectEvidence({ adb: vpn, options, expected })).system.defaultTransport, 'vpn');
});

async function collectCellular(overrides, operator = {}) {
  const { adb } = fakeAdb(overrides);
  return collectEvidence({ adb, options: { ...options, phase: 'cellular', reply: undefined, ...operator }, expected });
}

test('requires isolated cellular and ignores VPN history and an enabled Wi-Fi supplicant seen in other sections', async () => {
  const after = '\nNetwork Requests:\n  NetworkRequest [ Transports: WIFI Capabilities: INTERNET]\n\n' +
    'Network history:\n  ' + network(107, 'VPN', 'private.vpn.history 172.19.0.17') + '\n';
  const diagnostics = {
    'shell dumpsys -t 2 connectivity': currentNetworks([cellularNetwork], after),
    'shell cmd wifi status': 'Wifi is disabled\nWifi scanning is only available when wifi is enabled\nSupplicant state: SCANNING',
    'reverse --list': '\r\n',
  };
  const report = await collectCellular(diagnostics);
  assert.equal(report.cellularIsolation, 'met');
  assert.deepEqual(report.operatorReported, { freshReply: 'unchecked', vpn: 'off' });
  assert.equal((await collectCellular(diagnostics, { reply: 'missed' })).cellularIsolation, 'met');
  assert.equal((await collectCellular(diagnostics, { vpn: undefined })).cellularIsolation, 'unknown');
  for (const boundary of ['Restrict background: false', 'Network Requests:']) {
    const legacy = await collectCellular({ 'shell dumpsys -t 2 connectivity': currentNetworks([cellularNetwork], after, boundary) });
    assert.equal(legacy.cellularIsolation, 'met', boundary);
  }
});

test('rejects isolation when work-profile VPN, noncellular networks, Wi-Fi, ADB reverse, or operator VPN are present', async () => {
  const hiddenVpn = network(107, 'CELLULAR|VPN', 'owner=private.profile.vpn LinkAddresses: [172.19.0.18/24]');
  const cases = [
    [{ 'shell dumpsys -t 2 connectivity': currentNetworks([cellularNetwork, hiddenVpn]) }, {}, 'vpnNetworkPresent'],
    [{ 'shell dumpsys -t 2 connectivity': currentNetworks([cellularNetwork, network(108, 'ETHERNET')]) }, {}, 'nonCellularNetworkPresent'],
    [{ 'shell cmd wifi status': 'Wifi is enabled\nWifi is not connected' }, {}, 'wifiEnabled'],
    [{ 'reverse --list': '(reverse) tcp:41739 localabstract:private.desktop.socket' }, {}, 'adbReversePresent'],
    [{}, { vpn: 'on' }],
  ];
  for (const [diagnostics, reported, evidenceField] of cases) {
    const report = await collectCellular(diagnostics, { reply: 'received', ...reported });
    assert.equal(report.system.defaultTransport, 'cellular');
    if (evidenceField) assert.equal(report.system[evidenceField], true);
    assert.equal(report.cellularIsolation, 'not-met');
    assert.equal(report.operatorReported.freshReply, 'received');
    for (const secret of ['private.profile.vpn', '172.19.0.18', '41739', 'private.desktop.socket']) {
      assert.ok(!JSON.stringify(report).includes(secret));
    }
  }
});

test('does not clear alternate routes using a partial current-networks dump or missing permissions', async () => {
  const legacy = 'Active default network: 101\n  ' + cellularNetwork;
  const current = currentNetworks([cellularNetwork]);
  const partial = [
    legacy,
    current.split('Status for known UIDs:')[0],
    current.replace('Status for known UIDs:', '    Status for known UIDs:'),
    currentNetworks([cellularNetwork, 'NetworkAgentInfo{network{107} partial}']),
    currentNetworks([], 'Network history:\n  ' + cellularNetwork),
  ];
  for (const connectivity of partial) {
    const report = await collectCellular({ 'shell dumpsys -t 2 connectivity': connectivity }, { reply: 'received' });
    assert.equal(report.system.defaultTransport, 'cellular');
    assert.equal(report.system.vpnNetworkPresent, null);
    assert.equal(report.system.nonCellularNetworkPresent, null);
    assert.equal(report.cellularIsolation, 'unknown');
  }
  for (const [command, results, field] of [
    ['shell cmd wifi status', [undefined, 'Permission Denial', 'Wifi is disabling'], 'wifiEnabled'],
    ['reverse --list', [undefined, 'adb: reverse not supported', 'error: device disconnected'], 'adbReversePresent'],
  ]) {
    for (const value of results) {
      const report = await collectCellular({ [command]: value });
      assert.equal(report.system[field], null);
      assert.equal(report.cellularIsolation, 'unknown');
    }
  }
});

test('stops before querying installed app paths on a known emulator or inaccessible device', async () => {
  const explicit = fakeAdb();
  await assert.rejects(collectEvidence({ adb: explicit.adb, options: { ...options, serial: 'emulator-5556' }, expected }), /physical/);
  assert.equal(explicit.calls.length, 0);
  for (const override of [{ 'shell getprop ro.boot.qemu': '1' }, { 'shell getprop ro.kernel.qemu': undefined }]) {
    const target = fakeAdb(override);
    await assert.rejects(collectEvidence({ adb: target.adb, options, expected }), /physical/);
    assert.ok(target.calls.every(command => !command.includes('pm path')));
  }
});

test('refuses a different installed APK or an Android variant that cannot be measured', async () => {
  const wrong = fakeAdb({ ['shell sha256sum ' + apkPath]: 'f'.repeat(64) + '  ' + apkPath });
  await assert.rejects(collectEvidence({ adb: wrong.adb, options, expected }), /differs/);
  assert.ok(wrong.calls.every(command => !command.includes('dumpsys')));
  const split = fakeAdb({ 'shell pm path com.muster.mobile': 'package:' + apkPath + '\npackage:/data/app/split.apk' });
  await assert.rejects(collectEvidence({ adb: split.adb, options, expected }), /complete direct APK/);
  const unexpectedPath = fakeAdb({ 'shell pm path com.muster.mobile': 'package:/data/app/untrusted;path/base.apk' });
  await assert.rejects(collectEvidence({ adb: unexpectedPath.adb, options, expected }), /complete direct APK/);
  const inaccessible = fakeAdb({ ['shell sha256sum ' + apkPath]: undefined });
  await assert.rejects(collectEvidence({ adb: inaccessible.adb, options, expected }), /could not verify/);
});
