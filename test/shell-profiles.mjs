/**
 * Shell 配置档探测单测。
 * 运行: node test/shell-profiles.mjs
 */
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-profiles-'));
// profiles.ts 现 import shared/i18n（i18next）与 shared/types：用带目录解析与
// i18next shim 的 shared-compile 按依赖树转译，isShellProfileId/winUtf8 用真实现
const compile = createSharedCompiler(root, tmp);
const outFile = compile('main/shell/profiles.ts');
const mod = await import(pathToFileURL(outFile).href);
// 模块加载即后台预热（默认探测走进程级缓存）；先等它落定，瞬时错误用例才能
// 确定地从「无缓存」状态开始，而不是和真机预热竞速。
await mod.listShellProfilesAsync();

const env = {
  SystemRoot: 'C:\\Windows',
  ProgramFiles: 'C:\\Program Files',
  'ProgramFiles(x86)': 'C:\\Program Files (x86)',
  LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
  PATH: ''
};

function norm(p) {
  return path.normalize(p);
}

{
  const files = new Set([
    norm(path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')),
    norm(path.join(env.SystemRoot, 'System32', 'cmd.exe'))
  ]);
  const list = mod.listShellProfiles({
    exists: (p) => files.has(norm(p)),
    which: () => null,
    hasWslDistro: () => false,
    env,
    platform: 'win32'
  });
  assert.deepEqual(
    list.map((p) => p.id),
    ['powershell', 'cmd']
  );
  console.log('ok: only powershell+cmd when others missing');
}

{
  const files = new Set([
    norm(path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')),
    norm(path.join(env.SystemRoot, 'System32', 'cmd.exe')),
    norm(path.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe')),
    norm(path.join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe')),
    norm(path.join(env.SystemRoot, 'System32', 'wsl.exe'))
  ]);
  const deps = {
    exists: (p) => files.has(norm(p)),
    which: () => null,
    hasWslDistro: () => true,
    env,
    platform: 'win32'
  };
  const list = mod.listShellProfiles(deps);
  assert.deepEqual(
    list.map((p) => p.id),
    ['powershell', 'pwsh', 'cmd', 'git-bash', 'wsl']
  );
  const launch = mod.resolveShellLaunch('cmd', deps);
  assert.equal(launch.command, path.join(env.SystemRoot, 'System32', 'cmd.exe'));
  assert.deepEqual(launch.args, ['/d', '/k', 'chcp 65001>nul']);
  const ps = list.find((p) => p.id === 'powershell');
  assert.ok(ps);
  assert.equal(ps.args[0], '-NoLogo');
  assert.ok(ps.args.includes('-Command'));
  assert.throws(() => mod.resolveShellLaunch('nope', deps));
  console.log('ok: all five profiles when present');
}

{
  const files = new Set([norm(path.join(env.SystemRoot, 'System32', 'wsl.exe'))]);
  const list = mod.listShellProfiles({
    exists: (p) => files.has(norm(p)),
    which: () => null,
    hasWslDistro: () => false,
    env,
    platform: 'win32'
  });
  assert.ok(!list.some((p) => p.id === 'wsl'));
  console.log('ok: wsl skipped without distro');
}

// ---- POSIX：注入 platform 走 zsh/bash 分支（在 Windows 上也能测） ----
{
  const files = new Set(['/bin/zsh', '/bin/bash']);
  const list = mod.listShellProfiles({
    exists: (p) => files.has(p),
    which: () => null,
    hasWslDistro: () => false,
    env: { PATH: '' },
    platform: 'darwin'
  });
  // zsh/bash 排最前（后台 shell 任务取 profiles[0]，默认应为系统 shell）
  assert.deepEqual(list.map((p) => p.id), ['zsh', 'bash']);
  const zsh = list[0];
  assert.equal(zsh.command, '/bin/zsh');
  assert.deepEqual(zsh.args, ['-l']);
  console.log('ok: POSIX profiles (zsh first) via injected platform');
}

{
  // $SHELL 优先于标准路径
  const files = new Set(['/opt/homebrew/bin/zsh', '/bin/zsh']);
  const list = mod.listShellProfiles({
    exists: (p) => files.has(p),
    which: () => null,
    hasWslDistro: () => false,
    env: { PATH: '', SHELL: '/opt/homebrew/bin/zsh' },
    platform: 'darwin'
  });
  assert.equal(list[0].command, '/opt/homebrew/bin/zsh');
  console.log('ok: $SHELL wins for zsh');
}

{
  // POSIX 无 zsh/bash 时列表为空（Windows 五档全部不适用）
  const list = mod.listShellProfiles({
    exists: () => false,
    which: () => null,
    hasWslDistro: () => false,
    env: { PATH: '' },
    platform: 'linux'
  });
  assert.deepEqual(list, []);
  console.log('ok: bare POSIX host yields no Windows profiles');
}

// ---- 手工指定 Git Bash 路径（设置页 Shell 区块，shell-env 三件套 C）----
{
  // 手工值存在 → 优先返回（压过标准位置与 git 兄弟探测）
  const manual = 'D:\\Git\\bin\\bash.exe';
  mod.setManualGitBashPath(manual);
  const files = new Set([norm(manual), norm(path.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'))]);
  const deps = {
    exists: (p) => files.has(norm(p)),
    which: () => null,
    hasWslDistro: () => false,
    env,
    platform: 'win32'
  };
  const hit = mod.detectGitBashPath(deps);
  assert.equal(hit, norm(manual));
  // 手工值会进 listShellProfiles 的 git-bash 配置档
  const list = mod.listShellProfiles(deps);
  const gb = list.find((p) => p.id === 'git-bash');
  assert.ok(gb);
  assert.equal(gb.command, norm(manual));
  console.log('ok: manual Git Bash path wins over auto-detection');
}

{
  // 手工值不存在 → 忽略并回落自动探测
  const auto = norm(path.join(env.ProgramFiles, 'Git', 'bin', 'bash.exe'));
  mod.setManualGitBashPath('E:\\uninstalled\\bin\\bash.exe');
  const files = new Set([auto]);
  const deps = {
    exists: (p) => files.has(norm(p)),
    which: () => null,
    hasWslDistro: () => false,
    env,
    platform: 'win32'
  };
  assert.equal(mod.detectGitBashPath(deps), auto);
  console.log('ok: nonexistent manual path falls back to auto-detection');
}

{
  // 清除手工值 → 恢复纯自动；getManualGitBashPath 回环
  mod.setManualGitBashPath('D:\\Git\\bin\\bash.exe');
  assert.equal(mod.getManualGitBashPath(), 'D:\\Git\\bin\\bash.exe');
  mod.setManualGitBashPath('');
  assert.equal(mod.getManualGitBashPath(), null);
  mod.setManualGitBashPath(null);
  assert.equal(mod.getManualGitBashPath(), null);
  console.log('ok: setManualGitBashPath round-trips and clears');
}

// ---- 瞬时探测失败（EMFILE）：告警一次、不固化残缺缓存、可自愈 ----
// 只有默认探测路径（不传 deps）才走 defaultExists / existsMemo / cachedProfiles，
// 所以这里伪造 POSIX 文件系统并只让目标 shell 的 existsSync 抛瞬时错误，不碰真机 shell。

/**
 * 等上一轮后台预热/同步兜底探测落定，再清空进程级缓存与预热 promise。
 * setManualGitBashPath 变化即作废缓存（含 cachedGitBash），传 null 恢复自动探测。
 */
async function resetProfileCaches() {
  await new Promise((resolve) => setTimeout(resolve, 25));
  mod.setManualGitBashPath('__muster_reset__');
  mod.setManualGitBashPath(null);
}

const zshPath = '/bin/zsh';
const bashProbePath = `/__muster_shell_probe_${process.pid}_${Date.now()}/bin/bash`;

{
  const realExistsSync = fs.existsSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const realShell = process.env.SHELL;
  const realPath = process.env.PATH;
  const realWarn = console.warn;
  const warns = [];
  let failCode = 'EMFILE';
  let failRemaining = 2; // > 0 剩余抛错次数（抛完即视为存在）；0 不抛；-1 一直抛
  let hostHasShells = true; // false 模拟确定性「本机无可用 shell」
  let probes = 0;

  const warnsForBash = () => warns.filter((line) => line.includes(bashProbePath));

  try {
    console.warn = (...args) => {
      warns.push(args.map(String).join(' '));
    };
    fs.existsSync = (p) => {
      probes++;
      if (p === bashProbePath) {
        if (failRemaining !== 0) {
          if (failRemaining > 0) failRemaining--;
          const error = new Error(`injected ${failCode}`);
          error.code = failCode;
          throw error;
        }
        return hostHasShells;
      }
      return hostHasShells && p === zshPath;
    };
    process.env.SHELL = bashProbePath;
    process.env.PATH = '';
    Object.defineProperty(process, 'platform', {
      value: 'linux',
      writable: realPlatform.writable,
      enumerable: realPlatform.enumerable,
      configurable: realPlatform.configurable
    });
    await resetProfileCaches();

    // 第一次：EMFILE → 未确定（本次按未找到继续），告警含路径与错误码
    const first = await mod.listShellProfilesAsync();
    assert.deepEqual(first.map((p) => p.id), ['zsh'], '未确定探测本次按未找到继续');
    assert.equal(warnsForBash().length, 1, '瞬时探测失败应告警且只告警一次');
    assert.ok(warnsForBash()[0].includes('EMFILE'), '告警需含错误码');
    assert.ok(warnsForBash()[0].includes(bashProbePath), '告警需含探测路径');

    // 未确定结果不得固化：第二次仍失败并重新探测（同路径同类错误不重复告警）
    probes = 0;
    const second = await mod.listShellProfilesAsync();
    assert.deepEqual(second.map((p) => p.id), ['zsh']);
    assert.ok(probes > 0, '未确定结果不得写缓存，下一次应重新探测');
    assert.equal(warnsForBash().length, 1, '同路径同类错误不重复告警');

    // 探测恢复后自愈；确定性结果进入进程级缓存
    const third = await mod.listShellProfilesAsync();
    assert.deepEqual(third.map((p) => p.id), ['zsh', 'bash'], '瞬时失败后应能自愈');
    probes = 0;
    const cached = await mod.listShellProfilesAsync();
    assert.deepEqual(cached.map((p) => p.id), ['zsh', 'bash']);
    assert.equal(probes, 0, '确定性结果应命中进程级缓存');

    // 重置缓存/告警去重集后，同类瞬时错误重新告警一次（否则用户改完设置再也看不到线索）
    failRemaining = 1;
    await resetProfileCaches();
    const afterReset = await mod.listShellProfilesAsync();
    assert.deepEqual(afterReset.map((p) => p.id), ['zsh']);
    assert.equal(warnsForBash().length, 2, '重置后同类错误应重新告警一次');
    assert.deepEqual((await mod.listShellProfilesAsync()).map((p) => p.id), ['zsh', 'bash']);

    // ENOENT：确定的「不存在」，不告警且结果可缓存
    const warnsBeforeEnoent = warnsForBash().length;
    failCode = 'ENOENT';
    failRemaining = -1;
    await resetProfileCaches();
    const enoent = await mod.listShellProfilesAsync();
    assert.deepEqual(enoent.map((p) => p.id), ['zsh']);
    assert.equal(warnsForBash().length, warnsBeforeEnoent, 'ENOENT 不是瞬时故障，不应告警');
    probes = 0;
    const enoentCached = await mod.listShellProfilesAsync();
    assert.deepEqual(enoentCached.map((p) => p.id), ['zsh']);
    assert.equal(probes, 0, '确定性不存在应缓存');

    // 同步兜底路径同样不得固化未确定结果（缓存为 null 时直接现算）
    failCode = 'EMFILE';
    failRemaining = 1;
    await resetProfileCaches();
    assert.deepEqual(mod.listShellProfiles().map((p) => p.id), ['zsh']);
    assert.deepEqual(mod.listShellProfiles().map((p) => p.id), ['zsh', 'bash']);
    probes = 0;
    assert.deepEqual(mod.listShellProfiles().map((p) => p.id), ['zsh', 'bash']);
    assert.equal(probes, 0, '同步路径的确定性结果也应缓存');

    // 确定性「无可用 shell」仍快速失败：空列表进缓存，不再探测
    failRemaining = 0;
    hostHasShells = false;
    await resetProfileCaches();
    assert.deepEqual(await mod.listShellProfilesAsync(), []);
    probes = 0;
    assert.deepEqual(await mod.listShellProfilesAsync(), []);
    assert.deepEqual(mod.listShellProfiles(), []);
    assert.equal(probes, 0, '确定无可用 shell 应缓存空列表');
  } finally {
    fs.existsSync = realExistsSync;
    Object.defineProperty(process, 'platform', realPlatform);
    if (realShell === undefined) delete process.env.SHELL;
    else process.env.SHELL = realShell;
    if (realPath === undefined) delete process.env.PATH;
    else process.env.PATH = realPath;
    console.warn = realWarn;
    await resetProfileCaches();
  }
  console.log('ok: transient existsSync failures warn once, stay uncached and self-heal');
}

// ---- 异步 PATH 扫描（fsp.access）瞬时失败同样不固化 ----
{
  const realAccess = fsp.access;
  const realExistsSync = fs.existsSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const realPath = process.env.PATH;
  const realSystemRoot = process.env.SystemRoot;
  const realProgramFiles = process.env.ProgramFiles;
  const realWarn = console.warn;
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-access-probe-'));
  const cmdOnPath = path.join(binDir, 'cmd.exe');
  fs.writeFileSync(cmdOnPath, '');
  const powershellPath = path.join(
    'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  const warns = [];
  let accessFailures = 1;
  let accessCalls = 0;
  let syncProbes = 0;
  try {
    console.warn = (...args) => {
      warns.push(args.map(String).join(' '));
    };
    // 只有 powershell 走同步 existsSync；PATH 上的 cmd 模拟「异步扫描才看得见」
    fs.existsSync = (p) => {
      syncProbes++;
      return p === powershellPath;
    };
    // 第一次扫描 PATH 上的 cmd 时 access 瞬时失败；其它路径按 ENOENT 结束
    fsp.access = async (p) => {
      accessCalls++;
      if (p === cmdOnPath) {
        if (accessFailures > 0) {
          accessFailures--;
          const error = new Error('injected EMFILE');
          error.code = 'EMFILE';
          throw error;
        }
        return;
      }
      const error = new Error('injected ENOENT');
      error.code = 'ENOENT';
      throw error;
    };
    process.env.PATH = binDir;
    process.env.SystemRoot = 'C:\\Windows';
    process.env.ProgramFiles = 'C:\\Program Files';
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      writable: realPlatform.writable,
      enumerable: realPlatform.enumerable,
      configurable: realPlatform.configurable
    });
    await resetProfileCaches();

    // 第一次：fsp.access EMFILE → 该次按未找到继续（cmd 缺席），不得固化残缺列表
    const first = await mod.listShellProfilesAsync();
    assert.deepEqual(first.map((p) => p.id), ['powershell'], 'PATH 扫描失败时本次按未找到继续');
    const accessWarns = warns.filter((line) => line.includes(cmdOnPath));
    assert.equal(accessWarns.length, 1, 'fsp.access 失败应告警一次');
    assert.ok(accessWarns[0].includes('EMFILE'), '告警需含错误码');

    // 未确定结果未固化：access 恢复后重新扫 PATH 并自愈
    const second = await mod.listShellProfilesAsync();
    assert.deepEqual(second.map((p) => p.id), ['powershell', 'cmd'], 'access 恢复后应自愈');
    assert.equal(second[1].command, cmdOnPath);

    accessCalls = 0;
    syncProbes = 0;
    const third = await mod.listShellProfilesAsync();
    assert.deepEqual(third.map((p) => p.id), ['powershell', 'cmd']);
    assert.equal(accessCalls, 0, '确定性结果不得重新扫 PATH');
    assert.equal(syncProbes, 0, '确定性结果不得重新同步探测');
  } finally {
    fsp.access = realAccess;
    fs.existsSync = realExistsSync;
    Object.defineProperty(process, 'platform', realPlatform);
    if (realPath === undefined) delete process.env.PATH;
    else process.env.PATH = realPath;
    if (realSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = realSystemRoot;
    if (realProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = realProgramFiles;
    console.warn = realWarn;
    fs.rmSync(binDir, { recursive: true, force: true });
    await resetProfileCaches();
  }
  console.log('ok: async PATH access failure stays uncached and self-heals');
}

// ---- wsl 发行版探测失败同样按未确定处理（不固化「没有 wsl」）----
{
  const realExistsSync = fs.existsSync;
  const realExecFile = childProcess.execFile;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const realPath = process.env.PATH;
  const realSystemRoot = process.env.SystemRoot;
  const realProgramFiles = process.env.ProgramFiles;
  const realWarn = console.warn;
  const wslDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shell-wsl-probe-'));
  const wslExe = path.join(wslDir, 'wsl.exe');
  fs.writeFileSync(wslExe, '');
  const cmdPath = path.join('C:\\Windows', 'System32', 'cmd.exe');
  const warns = [];
  let distroFailures = 1;
  let distroOutput = 'Ubuntu\n';
  let execCalls = 0;
  let probes = 0;
  try {
    console.warn = (...args) => {
      warns.push(args.map(String).join(' '));
    };
    fs.existsSync = (p) => {
      probes++;
      return p === cmdPath;
    };
    // wsl.exe 探测不碰真机：第一次返回瞬时失败（EMFILE），之后输出 UTF-16LE 发行版列表
    childProcess.execFile = (_file, _args, _options, callback) => {
      execCalls++;
      if (distroFailures > 0) {
        distroFailures--;
        const error = new Error('injected EMFILE');
        error.code = 'EMFILE';
        callback(error);
        return {};
      }
      callback(null, Buffer.from(distroOutput, 'utf16le'));
      return {};
    };
    syncBuiltinESMExports();
    process.env.PATH = wslDir;
    process.env.SystemRoot = 'C:\\Windows';
    process.env.ProgramFiles = 'C:\\Program Files';
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      writable: realPlatform.writable,
      enumerable: realPlatform.enumerable,
      configurable: realPlatform.configurable
    });
    await resetProfileCaches();

    // 第一次：wsl 探测失败 → 未确定，本次不给出 wsl，但不得固化「本机没有 wsl」
    const first = await mod.listShellProfilesAsync();
    assert.deepEqual(first.map((p) => p.id), ['cmd'], 'wsl 探测失败时本次不给出 wsl');
    const wslWarns = warns.filter((line) => line.includes(wslExe));
    assert.equal(wslWarns.length, 1, 'wsl 探测失败应告警一次');
    assert.ok(wslWarns[0].includes('EMFILE'), 'wsl 告警需含错误码');

    probes = 0;
    const second = await mod.listShellProfilesAsync();
    assert.deepEqual(second.map((p) => p.id), ['cmd', 'wsl'], 'wsl 探测恢复后应自愈');
    assert.ok(probes > 0, 'wsl 未确定不得写缓存，下一次应重新探测');

    probes = 0;
    const third = await mod.listShellProfilesAsync();
    assert.deepEqual(third.map((p) => p.id), ['cmd', 'wsl']);
    assert.equal(probes, 0, 'wsl 确定性结果应命中进程级缓存');

    // 正常空输出 = 确定的「无发行版」：不告警、不进 unknown、结果可缓存
    const wslWarnsBeforeEmpty = warns.filter((line) => line.includes(wslExe)).length;
    distroOutput = '';
    await resetProfileCaches();
    execCalls = 0;
    const noDistro = await mod.listShellProfilesAsync();
    assert.deepEqual(noDistro.map((p) => p.id), ['cmd'], '空输出是确定的没有发行版');
    assert.equal(execCalls, 1, '空输出也应真实探测一次');
    assert.equal(
      warns.filter((line) => line.includes(wslExe)).length,
      wslWarnsBeforeEmpty,
      '确定无发行版不应告警'
    );
    probes = 0;
    execCalls = 0;
    const noDistroCached = await mod.listShellProfilesAsync();
    assert.deepEqual(noDistroCached.map((p) => p.id), ['cmd']);
    assert.equal(execCalls, 0, '确定无发行版应缓存，不再调用 wsl.exe');
    assert.equal(probes, 0, '确定无发行版应缓存，不再重新探测');
  } finally {
    fs.existsSync = realExistsSync;
    childProcess.execFile = realExecFile;
    syncBuiltinESMExports();
    Object.defineProperty(process, 'platform', realPlatform);
    if (realPath === undefined) delete process.env.PATH;
    else process.env.PATH = realPath;
    if (realSystemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = realSystemRoot;
    if (realProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = realProgramFiles;
    console.warn = realWarn;
    fs.rmSync(wslDir, { recursive: true, force: true });
    await resetProfileCaches();
  }
  console.log('ok: wsl distro probe failure stays uncached and self-heals');
}

// ---- Git Bash 默认探测同样不固化未确定结果 ----
{
  const realExistsSync = fs.existsSync;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const realPath = process.env.PATH;
  const realProgramFiles = process.env.ProgramFiles;
  const realWarn = console.warn;
  const gitBash = path.join('C:\\Program Files', 'Git', 'bin', 'bash.exe');
  const warns = [];
  let remaining = 1;
  let probes = 0;
  try {
    console.warn = (...args) => {
      warns.push(args.map(String).join(' '));
    };
    fs.existsSync = (p) => {
      probes++;
      if (p === gitBash) {
        if (remaining > 0) {
          remaining--;
          const error = new Error('injected EMFILE');
          error.code = 'EMFILE';
          throw error;
        }
        return true;
      }
      return false;
    };
    process.env.PATH = '';
    process.env.ProgramFiles = 'C:\\Program Files';
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      writable: realPlatform.writable,
      enumerable: realPlatform.enumerable,
      configurable: realPlatform.configurable
    });
    await resetProfileCaches();

    assert.equal(mod.detectGitBashPath(), null, '瞬时失败本次按未找到继续');
    assert.equal(warns.filter((line) => line.includes(gitBash)).length, 1);
    assert.ok(warns.find((line) => line.includes(gitBash)).includes('EMFILE'));
    assert.equal(norm(mod.detectGitBashPath()), norm(gitBash), '未确定不得固化，下一次应自愈');
    probes = 0;
    assert.equal(norm(mod.detectGitBashPath()), norm(gitBash));
    assert.equal(probes, 0, '确定性 Git Bash 结果应缓存');
  } finally {
    fs.existsSync = realExistsSync;
    Object.defineProperty(process, 'platform', realPlatform);
    if (realPath === undefined) delete process.env.PATH;
    else process.env.PATH = realPath;
    if (realProgramFiles === undefined) delete process.env.ProgramFiles;
    else process.env.ProgramFiles = realProgramFiles;
    console.warn = realWarn;
    await resetProfileCaches();
  }
  console.log('ok: Git Bash detection does not cache transient failures');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log('shell-profiles: all passed');
