/**
 * Regression & cross-platform verification for native koffi Win32 Job Object
 * and Windows interactive PTY precompiled Add-Type DLL caching.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createFixtureDirectory, createSharedCompiler } from './helpers/shared-compile.mjs';

const root = process.cwd();
const temp = createFixtureDirectory(root, 'native-windows-job-');
const compile = createSharedCompiler(root, path.join(temp, 'compiled'));

const nativeMod = await import(pathToFileURL(compile('main/agentSession/process/nativeWindowsJob.ts')));
const jobMod = await import(pathToFileURL(compile('main/agentSession/process/windowsJob.ts')));
const ptyWinMod = await import(pathToFileURL(compile('main/pty/interactiveWindows.ts')));

const {
  BELOW_NORMAL_PRIORITY_CLASS,
  DEFAULT_JOB_MAX_ACTIVE_PROCESSES,
  JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
  JOB_OBJECT_EXTENDED_LIMIT_INFORMATION,
  JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
  JOB_OBJECT_LIMIT_JOB_MEMORY,
  JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
  JOB_OBJECT_LIMIT_PRIORITY_CLASS,
  NativeWindowsJob,
  PROCESS_ALL_ACCESS,
  PROCESS_JOB_OPEN_ACCESS,
  STILL_ACTIVE,
  decodeExtendedLimitInfo,
  encodeExtendedLimitInfo,
  resolveWindowsJobLimits,
  tryLoadNativeWindowsJobApi
} = nativeMod;

const {
  STANDARD_WINDOWS_JOB_SCRIPT_SHA256,
  WindowsJob,
  assertWindowsJobProtocol,
  isStandardWindowsJobScript
} = jobMod;

const {
  WINDOWS_PTY_CONSOLE_DLL_NAME,
  WINDOWS_PTY_CONSOLE_HASH,
  WINDOWS_PTY_CONSOLE_HASH_NAME,
  defaultWindowsPtyCacheDir,
  windowsPtyBootstrap
} = ptyWinMod;

const standardJobScript = path.resolve('src/main/agentSession/drivers/codex/worker/windows-job.ps1');
const spawnedChildren = new Set();

function trackChild(child) {
  spawnedChildren.add(child);
  child.once('exit', () => spawnedChildren.delete(child));
  return child;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
}

async function waitUntil(predicate, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

try {
  // 1. Cross-platform safety: non-win32 platforms never touch koffi or kernel32.dll.
  {
    let loadAttempts = 0;
    for (const platform of ['darwin', 'linux']) {
      const api = tryLoadNativeWindowsJobApi({
        platform,
        loadKoffi() { loadAttempts++; throw new Error('must not load koffi on POSIX'); }
      });
      assert.equal(api, null, `${platform} must return null without loading native Win32 API`);
    }
    assert.equal(loadAttempts, 0, 'non-win32 must never attempt to load koffi/kernel32');

    const warnings = [];
    const unavailable = tryLoadNativeWindowsJobApi({
      platform: 'win32',
      loadKoffi() { throw new Error('simulated koffi load error'); },
      warn(msg) { warnings.push(msg); }
    });
    assert.equal(unavailable, null, 'koffi load failure must return null for PowerShell fallback');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /falling back to PowerShell guardian/);
  }

  // 2. Resource limit resolution & x64/x86 struct layout encoding/decoding.
  {
    const limits64 = resolveWindowsJobLimits({ env: {}, totalMemoryBytes: 32 * 1024 ** 3, is64Bit: true });
    assert.equal(limits64.limitFlags,
      JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PRIORITY_CLASS |
      JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY);
    assert.equal(limits64.priorityClass, BELOW_NORMAL_PRIORITY_CLASS);
    assert.equal(limits64.activeProcessLimit, DEFAULT_JOB_MAX_ACTIVE_PROCESSES);
    assert.equal(limits64.jobMemoryLimit, BigInt(16 * 1024 ** 3));

    const encoded64 = encodeExtendedLimitInfo(limits64, true);
    assert.equal(encoded64.length, 144);
    assert.deepEqual(decodeExtendedLimitInfo(encoded64, true), limits64);

    // Low-RAM machine floors memory limit at 4 GiB.
    const lowRam = resolveWindowsJobLimits({ env: {}, totalMemoryBytes: 4 * 1024 ** 3, is64Bit: true });
    assert.equal(lowRam.jobMemoryLimit, BigInt(4 * 1024 ** 3));

    // Env overrides: priority=normal, custom process/memory caps, disable flags.
    const custom = resolveWindowsJobLimits({
      env: { MUSTER_JOB_PRIORITY: 'normal', MUSTER_JOB_MAX_PROCESSES: '42', MUSTER_JOB_MAX_MEMORY_MB: '2048' },
      totalMemoryBytes: 32 * 1024 ** 3,
      is64Bit: true
    });
    assert.equal(custom.limitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS, 0);
    assert.equal(custom.priorityClass, 0);
    assert.equal(custom.activeProcessLimit, 42);
    assert.equal(custom.jobMemoryLimit, 2048n * 1024n * 1024n);

    const disabled = resolveWindowsJobLimits({
      env: { MUSTER_JOB_PRIORITY: 'normal', MUSTER_JOB_MAX_PROCESSES: '0', MUSTER_JOB_MAX_MEMORY_MB: 'off' },
      totalMemoryBytes: 32 * 1024 ** 3,
      is64Bit: true
    });
    assert.equal(disabled.limitFlags, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE);

    // 32-bit Windows: default >= 4 GiB memory limit is omitted to avoid uint32 overflow;
    // explicit <= 4095 MiB memory limit encodes at exact x86 offset 100.
    const limits32Default = resolveWindowsJobLimits({ env: {}, totalMemoryBytes: 16 * 1024 ** 3, is64Bit: false });
    assert.equal(limits32Default.limitFlags & JOB_OBJECT_LIMIT_JOB_MEMORY, 0);
    const limits32Custom = resolveWindowsJobLimits({
      env: { MUSTER_JOB_MAX_MEMORY_MB: '1024' },
      totalMemoryBytes: 16 * 1024 ** 3,
      is64Bit: false
    });
    const encoded32 = encodeExtendedLimitInfo(limits32Custom, false);
    assert.equal(encoded32.length, 112);
    assert.deepEqual(decodeExtendedLimitInfo(encoded32, false), limits32Custom);
  }

  // 3. Simulated Win32 API: fallback ladder, OpenProcess downgrade, PID-reuse rejection, reclaim retry.
  {
    const calls = [];
    const closedHandles = [];
    let activeChecks = 0;
    const mockApi = {
      CreateJobObjectW() { calls.push('CreateJobObjectW'); return 1001n; },
      SetInformationJobObject(_job, cls, info) {
        assert.equal(cls, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION);
        const decoded = decodeExtendedLimitInfo(info, true);
        calls.push(`SetInfo:0x${decoded.limitFlags.toString(16)}`);
        // Simulate ERROR_ACCESS_DENIED (5) when memory/process caps are requested;
        // must safely degrade to KILL_ON_JOB_CLOSE | PRIORITY_CLASS.
        if ((decoded.limitFlags & (JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_ACTIVE_PROCESS)) !== 0) {
          this._lastError = 5;
          return 0;
        }
        this._storedLimits = Buffer.from(info);
        return 1;
      },
      QueryInformationJobObject(_job, cls, buf) {
        if (cls === JOB_OBJECT_EXTENDED_LIMIT_INFORMATION) {
          this._storedLimits.copy(buf);
          return 1;
        }
        if (cls === JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION) {
          activeChecks++;
          buf.writeUInt32LE(activeChecks >= 2 ? 0 : 1, 40);
          return 1;
        }
        return 0;
      },
      AssignProcessToJobObject() { calls.push('Assign'); return 1; },
      TerminateJobObject() { calls.push('Terminate'); return 1; },
      OpenProcess(access) {
        calls.push(`OpenProcess:0x${access.toString(16)}`);
        if (access === PROCESS_JOB_OPEN_ACCESS) { this._lastError = 5; return null; }
        if (access === PROCESS_ALL_ACCESS) return 2002n;
        return null;
      },
      GetExitCodeProcess(_h, buf) { buf.writeUInt32LE(STILL_ACTIVE, 0); return 1; },
      CloseHandle(h) { closedHandles.push(h); return 1; },
      GetLastError() { return this._lastError ?? 0; }
    };

    const job = new NativeWindowsJob({
      api: mockApi,
      env: {},
      arch: 'x64',
      totalMemoryBytes: 16 * 1024 ** 3,
      sleep: async () => {}
    });
    job.open(12345);
    assert.deepEqual(calls.slice(0, 5), [
      `OpenProcess:0x${PROCESS_JOB_OPEN_ACCESS.toString(16)}`,
      `OpenProcess:0x${PROCESS_ALL_ACCESS.toString(16)}`,
      'CreateJobObjectW',
      `SetInfo:0x${(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PRIORITY_CLASS | JOB_OBJECT_LIMIT_ACTIVE_PROCESS | JOB_OBJECT_LIMIT_JOB_MEMORY).toString(16)}`,
      `SetInfo:0x${(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PRIORITY_CLASS).toString(16)}`
    ]);
    assert.equal(job.getAppliedLimits().limitFlags, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_PRIORITY_CLASS);
    assert.equal(job.queryExtendedLimits().priorityClass, BELOW_NORMAL_PRIORITY_CLASS);
    job.assign();
    await job.reclaim(500);
    assert.equal(activeChecks, 2);
    assert.equal(job.isClosed(), true);
    assert.deepEqual(closedHandles, [2002n, 1001n]);
    // Idempotent release must never double-close Win32 handles.
    job.release();
    assert.deepEqual(closedHandles, [2002n, 1001n]);

    // Exited PID must be rejected during open() and close its process handle.
    const exitedClosed = [];
    const exitedJob = new NativeWindowsJob({
      api: {
        ...mockApi,
        OpenProcess: () => 3003n,
        GetExitCodeProcess(_h, buf) { buf.writeUInt32LE(0, 0); return 1; },
        CloseHandle(h) { exitedClosed.push(h); return 1; }
      },
      arch: 'x64'
    });
    assert.throws(() => exitedJob.open(999), /Worker exited before Job open/);
    assert.deepEqual(exitedClosed, [3003n]);

    // Even KILL_ON_JOB_CLOSE failure must fail closed and leak zero handles.
    const failClosedHandles = [];
    const failClosedJob = new NativeWindowsJob({
      api: {
        ...mockApi,
        OpenProcess: () => 4004n,
        CreateJobObjectW: () => 5005n,
        SetInformationJobObject() { this._lastError = 5; return 0; },
        GetExitCodeProcess(_h, buf) { buf.writeUInt32LE(STILL_ACTIVE, 0); return 1; },
        CloseHandle(h) { failClosedHandles.push(h); return 1; }
      },
      arch: 'x64'
    });
    assert.throws(() => failClosedJob.open(888), /SetInformationJobObject failed \(Win32 error 5\)/);
    assert.deepEqual(failClosedHandles, [5005n, 4004n]);
  }

  // 4. Script protocol validation (fail-closed) and standard script detection.
  {
    assert.doesNotThrow(() => assertWindowsJobProtocol(standardJobScript));
    assert.equal(isStandardWindowsJobScript(standardJobScript), true);
    assert.match(STANDARD_WINDOWS_JOB_SCRIPT_SHA256, /^[0-9a-f]{64}$/);

    // CRLF copy of standard script still matches standard digest.
    const crlfCopy = path.join(temp, 'crlf-check', 'windows-job.ps1');
    fs.mkdirSync(path.dirname(crlfCopy), { recursive: true });
    const rawStandard = fs.readFileSync(standardJobScript, 'utf8').replace(/\r\n/g, '\n');
    fs.writeFileSync(crlfCopy, rawStandard.replace(/\n/g, '\r\n'), 'utf8');
    assert.equal(isStandardWindowsJobScript(crlfCopy), true);

    // Custom script with valid protocol header must NOT be treated as standard.
    const customNamed = path.join(temp, 'deny-job.ps1');
    fs.writeFileSync(customNamed, '# MUSTER_WINDOWS_JOB_PROTOCOL=opened-challenge-v1\nWrite-Output "{}"\n');
    assert.doesNotThrow(() => assertWindowsJobProtocol(customNamed));
    assert.equal(isStandardWindowsJobScript(customNamed), false);

    // Tampered file even if named windows-job.ps1 must NOT be treated as standard.
    const tamperedStandard = path.join(temp, 'tampered', 'windows-job.ps1');
    fs.mkdirSync(path.dirname(tamperedStandard), { recursive: true });
    fs.writeFileSync(tamperedStandard, rawStandard + '\n# injected custom test logic\n');
    assert.doesNotThrow(() => assertWindowsJobProtocol(tamperedStandard));
    assert.equal(isStandardWindowsJobScript(tamperedStandard), false);

    // Invalid protocol / missing / oversized script must fail closed synchronously.
    const badProtocol = path.join(temp, 'bad-protocol.ps1');
    fs.writeFileSync(badProtocol, '# wrong header\n');
    assert.throws(() => assertWindowsJobProtocol(badProtocol), /协议版本不匹配/);
    assert.throws(() => new WindowsJob(badProtocol, process.pid), /协议版本不匹配/);
    assert.throws(() => new WindowsJob(path.join(temp, 'missing.ps1'), process.pid), /Windows 进程守护文件不可用/);
    const oversized = path.join(temp, 'oversized.ps1');
    fs.writeFileSync(oversized, '# MUSTER_WINDOWS_JOB_PROTOCOL=opened-challenge-v1\n' + 'x'.repeat(130 * 1024));
    assert.throws(() => new WindowsJob(oversized, process.pid), /文件超出大小限制/);
  }

  // 5. interactiveWindows.ts PowerShell script generation & hardened DLL cache trust contract (P1-10).
  {
    assert.match(WINDOWS_PTY_CONSOLE_HASH, /^[0-9a-f]{64}$/);
    assert.equal(WINDOWS_PTY_CONSOLE_DLL_NAME, `muster-pty-console-${WINDOWS_PTY_CONSOLE_HASH}.dll`);
    assert.equal(WINDOWS_PTY_CONSOLE_HASH_NAME, `${WINDOWS_PTY_CONSOLE_DLL_NAME}.sha256`);

    // Private per-user directory preference: LOCALAPPDATA -> USERPROFILE; never TEMP/TMP; explicit override honored.
    assert.equal(
      defaultWindowsPtyCacheDir({ LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', TEMP: 'C:\\Windows\\Temp' }, 'C:\\Users\\alice'),
      'C:\\Users\\alice\\AppData\\Local\\MusterConsole\\pty-cache'
    );
    assert.equal(
      defaultWindowsPtyCacheDir({ USERPROFILE: 'C:\\Users\\bob', TEMP: 'C:\\Windows\\Temp', TMP: 'C:\\Windows\\Temp' }, 'C:\\Users\\fallback'),
      'C:\\Users\\bob\\AppData\\Local\\MusterConsole\\pty-cache'
    );
    assert.equal(
      defaultWindowsPtyCacheDir({ MUSTER_PTY_CACHE_DIR: 'D:\\test-cache', LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' }, 'C:\\Users\\alice'),
      'D:\\test-cache'
    );
    assert.ok(
      !defaultWindowsPtyCacheDir({ LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', TEMP: os.tmpdir(), TMP: os.tmpdir() })
        .toLowerCase().includes('\\temp\\'),
      'defaultWindowsPtyCacheDir must never fall back to shared TEMP/TMP'
    );

    const customCache = path.join(temp, 'pty-cache-check');
    const launch = windowsPtyBootstrap('\\\\.\\pipe\\muster-pty-test', 'tok-123', customCache);
    assert.equal(launch.env.MUSTER_PTY_OWNER_ENDPOINT, '\\\\.\\pipe\\muster-pty-test');
    assert.equal(launch.env.MUSTER_PTY_OWNER_TOKEN, 'tok-123');
    assert.equal(launch.env.MUSTER_PTY_CACHE_DIR, customCache);
    const encodedIdx = launch.args.indexOf('-EncodedCommand');
    assert.ok(encodedIdx >= 0);
    const decodedScript = Buffer.from(launch.args[encodedIdx + 1], 'base64').toString('utf16le');
    assert.match(decodedScript, new RegExp(WINDOWS_PTY_CONSOLE_DLL_NAME.replace('.', '\\.')));
    assert.match(decodedScript, new RegExp(WINDOWS_PTY_CONSOLE_HASH_NAME.replace(/\./g, '\\.')));
    assert.doesNotMatch(decodedScript, /GetTempPath|\$env:TEMP|\$env:TMP/i, 'bootstrap script must never use shared TEMP/TMP');
    assert.match(decodedScript, /\$env:LOCALAPPDATA/);
    assert.match(decodedScript, /\$env:USERPROFILE/);
    assert.match(decodedScript, /ReparsePoint/);
    // The Windows PowerShell security cmdlet can fail during module loading
    // even on an accessible profile. Read both explicit and inherited ACEs.
    assert.doesNotMatch(decodedScript, /\b(?:Get|Set)-Acl\b/i);
    assert.match(decodedScript, /\[IO\.Directory\]::GetAccessControl\(\$p\)/);
    assert.match(decodedScript, /\[IO\.File\]::GetAccessControl\(\$p\)/);
    assert.match(decodedScript, /GetAccessRules\(\$true,\$true,\[Security\.Principal\.SecurityIdentifier\]\)/);
    assert.match(decodedScript, /\[Security\.Principal\.WindowsIdentity\]::GetCurrent\(\)\.User/);
    // An elevated token can default to the Administrators group as owner. Do not
    // weaken the ownership check or change ACLs on pre-existing cache entries.
    assert.match(decodedScript, /\$ownerSid -ne \$ownerExpected/);
    assert.match(decodedScript, /\$security\.SetOwner\(\$user\)/);
    assert.match(decodedScript, /\$security\.SetAccessRuleProtection\(\$true,\$false\)/);
    assert.match(decodedScript, /::CreateDirectory\(\$cacheDir,\$security\)/);
    assert.deepEqual([...decodedScript.matchAll(/SetNewFileOwner \$(\w+) \$user/g)].map(m => m[1]), ['tmpDll', 'tmpHash']);
    assert.ok([launch.command, ...launch.args].join(' ').length < 32_767 - 256, 'reserve space for a longer Windows system path');
    assert.match(decodedScript, /S-1-1-0/);
    assert.match(decodedScript, /S-1-5-32-545/);
    assert.match(decodedScript, /S-1-5-11/);
    assert.doesNotMatch(decodedScript, /\bGet-FileHash\b/i, 'cache verification works without the optional hashing cmdlet');
    assert.match(decodedScript, /\[Security\.Cryptography\.SHA256\]::Create\(\)/);
    assert.match(decodedScript, /\$sha\.ComputeHash\(\$stream\)/);
    assert.match(decodedScript, /\$computed=FileDigest \$tmpDll/);
    assert.match(decodedScript, /\$actualHash=FileDigest \$dllPath/);
    assert.match(decodedScript, /-OutputAssembly\s+\$tmpDll/);
    assert.match(decodedScript, /\[System\.IO\.File\]::Move\(\$tmpDll,\$dllPath\)/);
    assert.match(decodedScript, /\[System\.IO\.File\]::Move\(\$tmpHash,\$hashPath\)/);
    assert.match(decodedScript, /Add-Type -LiteralPath \$dllPath/);
    assert.match(decodedScript, /type='started';consoleCache=\$script:consoleCache/);
    assert.match(decodedScript, /if \(!\$dllLoaded\) \{ Add-Type -TypeDefinition \$src \| Out-Null \}/);
    // Verify QuoteArgument backslash escaping survived template interpolation intact.
    assert.ok(decodedScript.includes("('\\' * (2*$slashes+1))"), 'QuoteArgument backslash literal must be preserved');
    for (const frame of ["type='hello'", "type='proof'", "type='started'", "type='completed'", "type='failed'"]) {
      assert.ok(decodedScript.includes(frame), `protocol frame ${frame} must be preserved`);
    }
  }

  // 6. Real Windows verification: native koffi Job + PowerShell fallback + PTY DLL cache.
  if (process.platform === 'win32') {
    const savedMode = process.env.MUSTER_WINDOWS_JOB_MODE;
    const savedPriority = process.env.MUSTER_JOB_PRIORITY;
    const savedMaxProcs = process.env.MUSTER_JOB_MAX_PROCESSES;
    const savedMaxMem = process.env.MUSTER_JOB_MAX_MEMORY_MB;
    const restoreEnv = () => {
      for (const [k, v] of [
        ['MUSTER_WINDOWS_JOB_MODE', savedMode],
        ['MUSTER_JOB_PRIORITY', savedPriority],
        ['MUSTER_JOB_MAX_PROCESSES', savedMaxProcs],
        ['MUSTER_JOB_MAX_MEMORY_MB', savedMaxMem]
      ]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };

    try {
      delete process.env.MUSTER_WINDOWS_JOB_MODE;
      delete process.env.MUSTER_JOB_PRIORITY;
      delete process.env.MUSTER_JOB_MAX_PROCESSES;
      delete process.env.MUSTER_JOB_MAX_MEMORY_MB;

      // 6a. Real child + grandchild tree owned by native koffi Job (zero powershell.exe).
      const treeFile = path.join(temp, 'tree-pids.json');
      const rootChild = trackChild(spawn(process.execPath, ['-e', `
        const fs = require('node:fs');
        const { spawn } = require('node:child_process');
        const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
        grand.once('spawn', () => fs.writeFileSync(${JSON.stringify(treeFile)}, JSON.stringify({ child: process.pid, grand: grand.pid })));
        setInterval(() => {}, 1000);
      `], { stdio: 'ignore', windowsHide: true }));
      await once(rootChild, 'spawn');
      const job = new WindowsJob(standardJobScript, rootChild.pid);
      assert.equal(job.mode, 'native', 'standard windows-job.ps1 must use native koffi Job on Windows');
      assert.equal(job.guardian, undefined, 'native Win32 Job must not spawn powershell.exe');
      await job.opened;
      await job.assign();
      await waitUntil(() => fs.existsSync(treeFile), 'grandchild spawned inside native Job');
      const { child: childPid, grand: grandPid } = JSON.parse(fs.readFileSync(treeFile, 'utf8'));
      assert.equal(alive(childPid), true);
      assert.equal(alive(grandPid), true);

      // QueryInformationJobObject round-trip: verify PriorityClass, ActiveProcessLimit & JobMemoryLimit.
      const limits = job.queryLimits();
      assert.ok(limits, 'queryLimits must return live Win32 Job limits');
      assert.notEqual(limits.limitFlags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0);
      assert.notEqual(limits.limitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS, 0);
      assert.equal(limits.priorityClass, BELOW_NORMAL_PRIORITY_CLASS);
      assert.notEqual(limits.limitFlags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS, 0);
      assert.equal(limits.activeProcessLimit, DEFAULT_JOB_MAX_ACTIVE_PROCESSES);
      assert.notEqual(limits.limitFlags & JOB_OBJECT_LIMIT_JOB_MEMORY, 0);
      assert.ok(limits.jobMemoryLimit >= BigInt(4 * 1024 ** 3));

      await job.reclaim();
      await job.waitForExit();
      assert.equal(alive(childPid), false, 'reclaim must terminate root child');
      assert.equal(alive(grandPid), false, 'reclaim must terminate grandchild');

      // 6b. Real Win32 Job with custom env overrides (MUSTER_JOB_PRIORITY=normal, MAX_PROCESSES, MAX_MEMORY_MB).
      process.env.MUSTER_JOB_PRIORITY = 'normal';
      process.env.MUSTER_JOB_MAX_PROCESSES = '42';
      process.env.MUSTER_JOB_MAX_MEMORY_MB = '512';
      const customChild = trackChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }));
      await once(customChild, 'spawn');
      const customJob = new WindowsJob(standardJobScript, customChild.pid);
      assert.equal(customJob.mode, 'native');
      await customJob.opened;
      await customJob.assign();
      const customLimits = customJob.queryLimits();
      assert.equal(customLimits.limitFlags & JOB_OBJECT_LIMIT_PRIORITY_CLASS, 0);
      assert.notEqual(customLimits.priorityClass, BELOW_NORMAL_PRIORITY_CLASS);
      assert.equal(customLimits.activeProcessLimit, 42);
      assert.equal(customLimits.jobMemoryLimit, 512n * 1024n * 1024n);
      await customJob.reclaim();
      await customJob.waitForExit();
      assert.equal(alive(customChild.pid), false);

      // 6c. abandon() before assign() leaves process untouched and releases handles cleanly.
      delete process.env.MUSTER_JOB_PRIORITY;
      delete process.env.MUSTER_JOB_MAX_PROCESSES;
      delete process.env.MUSTER_JOB_MAX_MEMORY_MB;
      const abandonChild = trackChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }));
      await once(abandonChild, 'spawn');
      const abandonJob = new WindowsJob(standardJobScript, abandonChild.pid);
      await abandonJob.opened;
      abandonJob.abandon();
      await abandonJob.waitForExit();
      assert.equal(alive(abandonChild.pid), true, 'abandon before assign must not terminate the process');
      abandonChild.kill('SIGKILL');
      await once(abandonChild, 'exit');

      // 6d. MUSTER_WINDOWS_JOB_MODE=powershell forces PowerShell fallback.
      process.env.MUSTER_WINDOWS_JOB_MODE = 'powershell';
      const psChild = trackChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }));
      await once(psChild, 'spawn');
      const psJob = new WindowsJob(standardJobScript, psChild.pid);
      assert.equal(psJob.mode, 'powershell', 'MUSTER_WINDOWS_JOB_MODE=powershell must use PowerShell guardian');
      assert.ok(psJob.guardian?.pid > 0);
      await psJob.opened;
      await psJob.assign();
      await psJob.reclaim();
      await psJob.waitForExit();
      assert.equal(alive(psChild.pid), false);
      delete process.env.MUSTER_WINDOWS_JOB_MODE;

      // 6e. Custom script with valid protocol routes to PowerShell fallback automatically.
      const customScript = path.join(temp, 'custom-fallback-job.ps1');
      fs.writeFileSync(customScript, `# MUSTER_WINDOWS_JOB_PROTOCOL=opened-challenge-v1
param([int]$WorkerPid)
$ErrorActionPreference = 'Stop'
$worker = [System.Diagnostics.Process]::GetProcessById($WorkerPid)
$null = $worker.Handle
[Console]::Out.WriteLine('{"type":"opened"}')
$command = [Console]::In.ReadLine()
if ($command -ne 'assign') { return }
[Console]::Out.WriteLine('{"type":"ready"}')
while ($null -ne ($command = [Console]::In.ReadLine())) {
  if ($command -ne 'reclaim') { continue }
  $worker.Kill()
  $worker.WaitForExit()
  [Console]::Out.WriteLine('{"type":"released"}')
  break
}`);
      const customScriptChild = trackChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true }));
      await once(customScriptChild, 'spawn');
      const customScriptJob = new WindowsJob(customScript, customScriptChild.pid);
      assert.equal(customScriptJob.mode, 'powershell', 'custom job script must fall back to PowerShell');
      await customScriptJob.opened;
      await customScriptJob.assign();
      await customScriptJob.reclaim();
      await customScriptJob.waitForExit();
      assert.equal(alive(customScriptChild.pid), false);

      // 6f. Real Windows PTY bootstrap DLL cache: cold compile, warm hit, concurrent race, corrupt fallback.
      const runCacheCheck = (cacheDir, script) => execFileSync(
        path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
        { env: { ...process.env, MUSTER_PTY_CACHE_DIR: cacheDir }, windowsHide: true }
      );
      const runBootstrap = async cacheDir => {
        const endpoint = `\\\\.\\pipe\\muster-pty-cache-test-${randomBytes(8).toString('hex')}`;
        const token = randomBytes(16).toString('hex');
        const frames = [];
        let doneResolve, doneReject;
        const done = new Promise((resolve, reject) => { doneResolve = resolve; doneReject = reject; });
        const server = net.createServer(socket => {
          socket.setEncoding('utf8');
          let buf = '';
          socket.on('data', chunk => {
            buf += chunk;
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
              const frame = JSON.parse(buf.slice(0, idx));
              buf = buf.slice(idx + 1);
              frames.push(frame);
              if (frame.type === 'hello') {
                socket.write(JSON.stringify({ type: 'challenge', nonce: 'n1' }) + '\n');
              } else if (frame.type === 'proof') {
                socket.write(JSON.stringify({
                  type: 'run',
                  command: process.execPath,
                  args: ['-e', 'process.exit(0)'],
                  cwd: temp,
                  env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows' }
                }) + '\n');
              } else if (frame.type === 'completed') {
                socket.end();
                doneResolve(frame.code);
              } else if (frame.type === 'failed') {
                socket.end();
                doneReject(new Error(frame.error));
              }
            }
          });
        });
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(endpoint, resolve); });
        const launch = windowsPtyBootstrap(endpoint, token, cacheDir);
        const proc = trackChild(spawn(launch.command, launch.args, {
          env: { ...process.env, ...launch.env },
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        }));
        let stderr = '';
        proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
        let timeoutId = null;
        try {
          const code = await Promise.race([
            done,
            new Promise((_, reject) => {
              const timer = setTimeout(() => reject(new Error(`PTY bootstrap timed out; stderr=${stderr}`)), 15_000).unref();
              timeoutId = timer;
            })
          ]);
          await once(proc, 'exit');
          return { code, frames, stderr, cache: frames.find(frame => frame.type === 'started')?.consoleCache };
        } finally {
          if (timeoutId) clearTimeout(timeoutId);
          if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
          await new Promise(resolve => server.close(() => resolve()));
        }
      };

      // Let the bootstrap create its own leaf with the same rights it would get
      // in production. Exercise the real Windows token, including elevated CI.
      const privateTestRoot = path.join(
        path.dirname(defaultWindowsPtyCacheDir({ LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE })),
        `pty-cache-test-${process.pid}-${randomBytes(6).toString('hex')}`
      );
      try {
        const ptyCacheDir = path.join(privateTestRoot, 'trusted-cache');
        const dllFile = path.join(ptyCacheDir, WINDOWS_PTY_CONSOLE_DLL_NAME);
        const hashFile = path.join(ptyCacheDir, WINDOWS_PTY_CONSOLE_HASH_NAME);

        // Cold concurrent compile (2 racing bootstraps): both succeed, single DLL + .sha256 cached, zero .tmp leftovers, zero stderr.
        const [coldA, coldB] = await Promise.all([runBootstrap(ptyCacheDir), runBootstrap(ptyCacheDir)]);
        assert.equal(coldA.code, 0);
        assert.equal(coldB.code, 0);
        assert.equal(coldA.stderr, '', 'PTY bootstrap must emit no stderr');
        assert.equal(coldB.stderr, '', 'PTY bootstrap must emit no stderr');
        const coldModes = [coldA.cache, coldB.cache];
        assert.ok(coldModes.includes('cached'), 'expected a cached console on cold compile, got ' + JSON.stringify(coldModes));
        assert.ok(fs.existsSync(dllFile), 'compiled console DLL must be persisted in private cache dir');
        assert.ok(fs.existsSync(hashFile), 'SHA-256 sidecar must be persisted alongside DLL');
        const verifyOwner = [
          "$ErrorActionPreference = 'Stop'",
          '$user = [Security.Principal.WindowsIdentity]::GetCurrent().User',
          '$dir = [IO.Directory]::GetAccessControl($env:MUSTER_PTY_CACHE_DIR)',
          "if (!$dir.AreAccessRulesProtected) { throw 'cache inherited unrelated permissions' }",
          '$entries = @($dir) + @(foreach ($file in [IO.Directory]::GetFiles($env:MUSTER_PTY_CACHE_DIR)) { [IO.File]::GetAccessControl($file) })',
          'foreach ($entry in $entries) {',
          "  if (!$user.Equals($entry.GetOwner([Security.Principal.SecurityIdentifier]))) { throw 'wrong PTY cache owner' }",
          '}'
        ].join('\n');
        runCacheCheck(ptyCacheDir, verifyOwner);
        assert.ok(fs.statSync(dllFile).size > 0);
        const expectedDigest = createHash('sha256').update(fs.readFileSync(dllFile)).digest('hex');
        assert.equal(fs.readFileSync(hashFile, 'utf8').trim().toLowerCase(), expectedDigest, '.sha256 sidecar must match DLL SHA-256');
        assert.deepEqual(
          fs.readdirSync(ptyCacheDir).sort(),
          [WINDOWS_PTY_CONSOLE_DLL_NAME, WINDOWS_PTY_CONSOLE_HASH_NAME].sort(),
          'no leftover .tmp.dll or .tmp.sha256 files'
        );

        // Warm cache hit: reuses existing trusted DLL with mtime untouched, succeeds cleanly.
        const mtimeBefore = fs.statSync(dllFile).mtimeMs;
        const warm = await runBootstrap(ptyCacheDir);
        assert.equal(warm.code, 0);
        assert.equal(warm.cache, 'cached', 'unchanged mtime alone does not prove the DLL was loaded');
        assert.equal(warm.stderr, '');
        assert.equal(fs.statSync(dllFile).mtimeMs, mtimeBefore, 'warm run must reuse cached DLL without recompiling');

        // Tampered .sha256 mismatch: refuses to load DLL, safely falls back to in-memory Add-Type.
        const badHashDir = path.join(privateTestRoot, 'bad-hash');
        fs.mkdirSync(badHashDir, { recursive: true });
        fs.copyFileSync(dllFile, path.join(badHashDir, WINDOWS_PTY_CONSOLE_DLL_NAME));
        fs.writeFileSync(path.join(badHashDir, WINDOWS_PTY_CONSOLE_HASH_NAME), '0'.repeat(64), 'utf8');
        const badHashRun = await runBootstrap(badHashDir);
        assert.match(badHashRun.cache, /^memory:/);
        assert.equal(badHashRun.code, 0, 'SHA-256 mismatch must safely fall back to in-memory Add-Type');
        assert.equal(badHashRun.stderr, '');

        // Missing .sha256 sidecar: refuses to load unverified DLL and does NOT silently bless it with a new .sha256.
        const missingHashDir = path.join(privateTestRoot, 'missing-hash');
        fs.mkdirSync(missingHashDir, { recursive: true });
        fs.copyFileSync(dllFile, path.join(missingHashDir, WINDOWS_PTY_CONSOLE_DLL_NAME));
        const missingHashRun = await runBootstrap(missingHashDir);
        assert.match(missingHashRun.cache, /^memory:/);
        assert.equal(missingHashRun.code, 0, 'missing .sha256 must safely fall back to in-memory Add-Type');
        assert.equal(missingHashRun.stderr, '');
        assert.equal(fs.existsSync(path.join(missingHashDir, WINDOWS_PTY_CONSOLE_HASH_NAME)), false, 'must not bless pre-existing unverified DLL');

        // Corrupted DLL (even with matching .sha256): safely falls back to in-memory Add-Type -TypeDefinition.
        const corruptCacheDir = path.join(privateTestRoot, 'pty-dll-corrupt');
        fs.mkdirSync(corruptCacheDir, { recursive: true });
        const corruptPayload = Buffer.from('not-a-valid-pe-dll', 'utf8');
        fs.writeFileSync(path.join(corruptCacheDir, WINDOWS_PTY_CONSOLE_DLL_NAME), corruptPayload);
        fs.writeFileSync(
          path.join(corruptCacheDir, WINDOWS_PTY_CONSOLE_HASH_NAME),
          createHash('sha256').update(corruptPayload).digest('hex'),
          'utf8'
        );
        const fallback = await runBootstrap(corruptCacheDir);
        assert.match(fallback.cache, /^memory:/);
        assert.equal(fallback.code, 0, 'corrupted cached DLL must safely fall back to in-memory Add-Type');
        assert.equal(fallback.stderr, '');

        // Untrusted ACL directory (writable by BUILTIN\Users S-1-5-32-545): must NOT cache/load DLL, falls back to in-memory Add-Type.
        const untrustedAclDir = path.join(privateTestRoot, 'untrusted-acl');
        fs.mkdirSync(untrustedAclDir, { recursive: true });
        const grantUsersModifyScript = [
          "$ErrorActionPreference = 'Stop'",
          '$acl = [IO.Directory]::GetAccessControl($env:MUSTER_PTY_CACHE_DIR)',
          '$acl.SetOwner([Security.Principal.WindowsIdentity]::GetCurrent().User)',
          `$sid = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-545')`,
          `$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'Modify', 'ContainerInherit,ObjectInherit', 'None', 'Allow')`,
          `$acl.AddAccessRule($rule)`,
          '[IO.Directory]::SetAccessControl($env:MUSTER_PTY_CACHE_DIR, $acl)'
        ].join('; ');
        runCacheCheck(untrustedAclDir, grantUsersModifyScript);
        const untrustedRun = await runBootstrap(untrustedAclDir);
        assert.match(untrustedRun.cache, /^memory:directory/);
        assert.equal(untrustedRun.code, 0, 'untrusted ACL cache dir must safely fall back to in-memory Add-Type');
        assert.equal(untrustedRun.stderr, '');
        assert.deepEqual(fs.readdirSync(untrustedAclDir), [], 'must not write or trust DLL inside an untrusted ACL directory');
      } finally {
        fs.rmSync(privateTestRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    } finally {
      restoreEnv();
    }
    console.log('native-windows-job: OK (win32 real koffi Job + resource limits + PowerShell fallback + PTY DLL cache + POSIX simulation)');
  } else {
    console.log(`native-windows-job: OK (${process.platform} simulated Win32 Job + POSIX guard + PTY DLL cache contract; real Win32 skipped)`);
  }
} finally {
  for (const child of spawnedChildren) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
