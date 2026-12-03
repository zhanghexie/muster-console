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
const fixture = new Map([
  ['get-state', 'device'],
  ['shell getprop ro.kernel.qemu', ''],
  ['shell getprop ro.boot.qemu', ''],
  ['shell getprop ro.build.version.sdk', '35'],
  ['shell getconf PAGE_SIZE', '16384'],
  ['shell pm path com.muster.mobile', 'package:' + apkPath],
  ['shell sha256sum ' + apkPath, expected + '  ' + apkPath],
  ['shell dumpsys -t 2 package com.muster.mobile', '  versionCode=3 minSdk=26 targetSdk=36\n  installerPackageName=private-installer'],
  ['shell dumpsys -t 2 connectivity',
    'Active default network: 101\n' +
    '  NetworkAgentInfo{network{100}  handle{1}  ni{WIFI CONNECTED} nc{[ Transports: WIFI Capabilities: INTERNET]}\n' +
    '  NetworkAgentInfo{network{101}  handle{2}  ni{MOBILE CONNECTED} nc{[ Transports: CELLULAR Capabilities: INTERNET]}\n' +
    '  LinkAddresses: [10.12.13.14/24]\n'],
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
    system: { defaultTransport: 'cellular', wakefulness: 'asleep', deepIdle: 'IDLE', batterySaver: true,
      externalPower: true, remoteServiceForeground: true },
    operatorReported: { freshReply: 'received', vpn: 'off' },
  });
  const json = JSON.stringify(report);
  for (const secret of [options.serial, apkPath, 'private-notification', 'private-installer', '10.12.13.14']) {
    assert.ok(!json.includes(secret));
  }
  assert.equal(calls.length, fixture.size);
});

test('treats unrecognized diagnostics and an unobserved reply as unknown', async () => {
  const { adb } = fakeAdb({
    'shell getconf PAGE_SIZE': 'unavailable',
    'shell dumpsys -t 2 connectivity': 'unknown OEM text with private details',
    'shell dumpsys -t 2 power': undefined,
    'shell cmd deviceidle get deep': 'Unknown command',
    'shell settings get global low_power': 'null',
    'shell dumpsys -t 2 activity services com.muster.mobile': 'ACTIVITY MANAGER SERVICES\n  (nothing)',
    'shell dumpsys -t 2 battery': 'no state',
  });
  const result = await collectEvidence({ adb, options: { ...options, phase: 'cold-offline', reply: undefined }, expected });
  assert.deepEqual(result.system, { defaultTransport: 'unknown', wakefulness: 'unknown', deepIdle: 'unknown',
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
