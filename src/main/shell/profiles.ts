import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { ResolvedLaunch, ShellProfile, ShellProfileId } from '../../shared/types';
import { isShellProfileId } from '../../shared/types';
import { CMD_UTF8_ARGS, POWERSHELL_UTF8_BOOT } from '../encoding/winUtf8';
import { t } from '../../shared/i18n';

/** 探测三态：yes/no 是确定结果，unknown 表示探测本身失败（瞬时 EMFILE / wsl 探测失败等） */
type ProbeState = 'yes' | 'no' | 'unknown';

export interface ShellProbeDeps {
  exists: (filePath: string) => boolean;
  which: (command: string) => string | null;
  hasWslDistro: () => boolean;
  env: NodeJS.ProcessEnv;
  /** 平台判定（默认 process.platform）；测试注入 'darwin'/'linux' 走 POSIX 分支 */
  platform?: NodeJS.Platform;
  /**
   * 用户在设置页手工指定的 Git Bash 路径（settings 页 Shell 区块维护）。
   * 非空且存在时探测直接返回该值（优先于一切自动探测）；不存在时忽略并回落自动探测。
   * 缺省走进程内 manualGitBashPath（由 ConfigManager 在加载/更新配置时注入）。
   */
  manualGitBashPath?: string | null;
}

/**
 * 默认探测 deps：额外记录「本次探测是否出现未确定结果」。
 * 只用于缓存决策——残缺列表照常返回给本次调用，但不固化到进程级缓存。
 */
interface TrackedShellProbeDeps extends ShellProbeDeps {
  indeterminate: () => boolean;
}

/** 配置档显示名（仅展示；匹配一律走 id） */
const PROFILE_LABELS: Record<ShellProfileId, string> = {
  powershell: 'Windows PowerShell',
  pwsh: 'PowerShell',
  cmd: t('命令提示符'),
  'git-bash': 'Git Bash',
  wsl: 'WSL',
  zsh: 'zsh',
  bash: 'bash'
};

/** 已告警的「错误码 + 路径」：同一路径同类瞬时错误只 warn 一次，避免刷屏 */
const warnedExistsFailures = new Set<string>();

function probeFailureCode(error: unknown): string {
  const err = error as (NodeJS.ErrnoException & { signal?: string }) | null | undefined;
  if (typeof err?.code === 'string' && err.code) return err.code;
  if (typeof err?.signal === 'string' && err.signal) return err.signal;
  return 'UNKNOWN';
}

/** 未确定探测留一条带路径与错误码的线索；同路径同类错误进程内只告警一次 */
function warnIndeterminate(filePath: string, code: string): void {
  const key = `${code}\u0000${filePath}`;
  if (warnedExistsFailures.has(key)) return;
  warnedExistsFailures.add(key);
  console.warn(
    `[shell-profiles] 探测失败（按未确定处理，不固化缓存）: ${filePath} (${code})`
  );
}

/**
 * 存在性探测：ENOENT 是确定的「不存在」；其它异常（EMFILE/ENFILE 等瞬时资源错误）
 * 记一次 warn（含路径与错误码）后按「未确定」返回——本次解析按未找到继续，但调用方
 * 不得把它固化成确定结果（existsMemo / cachedProfiles / cachedGitBash 都不写）。
 */
function probeExists(filePath: string): ProbeState {
  try {
    return fs.existsSync(filePath) ? 'yes' : 'no';
  } catch (error) {
    const code = probeFailureCode(error);
    if (code === 'ENOENT') return 'no';
    warnIndeterminate(filePath, code);
    return 'unknown';
  }
}

function defaultExists(filePath: string, onIndeterminate?: () => void): boolean {
  const probe = probeExists(filePath);
  if (probe === 'unknown') onIndeterminate?.();
  return probe === 'yes';
}

/** 在 PATH 中找可执行文件；Windows 下补 .exe */
function defaultWhich(command: string, onIndeterminate?: () => void): string | null {
  const pathEnv = process.env.PATH ?? '';
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
      : [''];
  const names =
    process.platform === 'win32' && !path.extname(command)
      ? exts.map((e) => command + e.toLowerCase())
      : [command];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (defaultExists(full, onIndeterminate)) return full;
    }
  }
  return null;
}

function defaultHasWslDistro(): boolean {
  try {
    const out = execFileSync('wsl.exe', ['-l', '-q'], {
      encoding: 'buffer',
      timeout: 4000,
      windowsHide: true
    }) as Buffer;
    return wslDistroTextHasEntry(out);
  } catch {
    return false;
  }
}

/** wsl -l 默认 UTF-16LE 输出；有非空行即存在发行版 */
function wslDistroTextHasEntry(out: Buffer): boolean {
  const text = out.toString('utf16le').replace(/\0/g, '');
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => l.length > 0);
}

function defaultDeps(): TrackedShellProbeDeps {
  let indeterminate = false;
  const markUnknown = () => {
    indeterminate = true;
  };
  return {
    exists: (filePath) => defaultExists(filePath, markUnknown),
    which: (command) => defaultWhich(command, markUnknown),
    hasWslDistro: defaultHasWslDistro,
    env: process.env,
    platform: process.platform,
    manualGitBashPath: manualGitBashOverride,
    indeterminate: () => indeterminate
  };
}

function depsPlatform(d: ShellProbeDeps): NodeJS.Platform {
  return d.platform ?? process.platform;
}

function firstExisting(candidates: string[], exists: (p: string) => boolean): string | null {
  for (const c of candidates) {
    if (c && exists(c)) return c;
  }
  return null;
}

function resolvePowerShell(deps: ShellProbeDeps): ShellProfile | null {
  const root = deps.env.SystemRoot || deps.env.SYSTEMROOT || 'C:\\Windows';
  const full = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (!deps.exists(full)) return null;
  return {
    id: 'powershell',
    label: PROFILE_LABELS.powershell,
    command: full,
    args: ['-NoLogo', '-NoExit', '-Command', POWERSHELL_UTF8_BOOT]
  };
}

function resolvePwsh(deps: ShellProbeDeps): ShellProfile | null {
  const candidates = [
    deps.which('pwsh'),
    path.join(deps.env['ProgramFiles'] || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    path.join(deps.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'PowerShell', '7', 'pwsh.exe')
  ].filter((x): x is string => !!x);
  const full = firstExisting(candidates, deps.exists);
  if (!full) return null;
  return {
    id: 'pwsh',
    label: PROFILE_LABELS.pwsh,
    command: full,
    args: ['-NoLogo', '-NoExit', '-Command', POWERSHELL_UTF8_BOOT]
  };
}

function resolveCmd(deps: ShellProbeDeps): ShellProfile | null {
  const root = deps.env.SystemRoot || deps.env.SYSTEMROOT || 'C:\\Windows';
  const full = path.join(root, 'System32', 'cmd.exe');
  const resolved = deps.exists(full) ? full : deps.which('cmd');
  if (!resolved) return null;
  return {
    id: 'cmd',
    label: PROFILE_LABELS.cmd,
    command: resolved,
    args: [...CMD_UTF8_ARGS]
  };
}

/**
 * Git Bash 探测（供终端 profile 与 Pi shellPath 同步共用）。
 * 候选顺序：
 * 0. 用户手工指定（设置页 Shell 区块 → AppConfig.shell.manualGitBashPath；存在才生效）
 * 1. 标准安装位置（Program Files / LOCALAPPDATA Programs）
 * 2. PATH 上 git.exe 的兄弟 bash：`<root>\cmd\git.exe → <root>\bin\bash.exe`、
 *    `<root>\mingw64\bin\git.exe → <root>\usr\bin\bash.exe`（覆盖自定义安装盘如 D:\Git）
 * 3. PATH 上的 bash（排除 WindowsApps 里的 WSL 占位 stub，它不是真 bash）
 *
 * 默认探测（不传 deps）走进程级缓存；显式传 deps 供测试注入，不进缓存。
 */
export function detectGitBashPath(deps: Partial<ShellProbeDeps> = {}): string | null {
  if (!deps || Object.keys(deps).length === 0) {
    if (cachedGitBash !== undefined) return cachedGitBash;
    const d = defaultDeps();
    const found = detectGitBashPathWith(d);
    // 未确定（瞬时 EMFILE 等）不等于「本机没有 Git Bash」：保留 undefined，下次重试
    if (!d.indeterminate()) cachedGitBash = found;
    return found;
  }
  return detectGitBashPathWith({ ...defaultDeps(), ...deps });
}

function detectGitBashPathWith(d: ShellProbeDeps): string | null {
  if (depsPlatform(d) !== 'win32') return null;
  // 0. 用户手工指定优先；路径不存在（卸载/改名）则忽略回落自动探测
  const manual = typeof d.manualGitBashPath === 'string' ? d.manualGitBashPath.trim() : '';
  if (manual && d.exists(manual)) return manual;
  const pf = d.env['ProgramFiles'] || 'C:\\Program Files';
  const pf86 = d.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const local = d.env.LOCALAPPDATA || '';
  const standard = [
    path.join(pf, 'Git', 'bin', 'bash.exe'),
    path.join(pf, 'Git', 'usr', 'bin', 'bash.exe'),
    path.join(pf86, 'Git', 'bin', 'bash.exe'),
    path.join(pf86, 'Git', 'usr', 'bin', 'bash.exe'),
    local ? path.join(local, 'Programs', 'Git', 'bin', 'bash.exe') : ''
  ];
  const hit = firstExisting(standard, d.exists);
  if (hit) return hit;

  const git = d.which('git');
  if (git) {
    const gitDir = path.dirname(git);
    const root = path.dirname(gitDir);
    const fromGit = [
      // D:\Git\cmd\git.exe → D:\Git\bin\bash.exe
      path.join(root, 'bin', 'bash.exe'),
      // <root>\mingw64\bin\git.exe → <root>\usr\bin\bash.exe
      path.join(root, 'usr', 'bin', 'bash.exe'),
      // 便携版偶尔直接 <root>\git.exe
      path.join(gitDir, 'bin', 'bash.exe')
    ];
    const found = firstExisting(fromGit, d.exists);
    if (found) return found;
  }

  const bash = d.which('bash');
  // WindowsApps\bash.exe 是 WSL 启动器 stub（0 字节重解析点），pi/终端都不能当真 bash 用
  if (bash && !/\\WindowsApps\\/i.test(bash)) {
    if (d.exists(bash)) return bash;
  }
  return null;
}

function resolveGitBash(deps: ShellProbeDeps): ShellProfile | null {
  const full = detectGitBashPath(deps);
  if (!full) return null;
  // ConPTY 下先切 UTF-8 代码页，再 exec 回交互 login shell（避免 Ink/CLI 原始 UTF-8 被当 GBK）
  return {
    id: 'git-bash',
    label: PROFILE_LABELS['git-bash'],
    command: full,
    args: ['-lc', 'chcp.com 65001 >/dev/null 2>&1; exec "$BASH" --login -i']
  };
}

function resolveWsl(deps: ShellProbeDeps): ShellProfile | null {
  const root = deps.env.SystemRoot || deps.env.SYSTEMROOT || 'C:\\Windows';
  const full = path.join(root, 'System32', 'wsl.exe');
  const resolved = deps.exists(full) ? full : deps.which('wsl');
  if (!resolved) return null;
  if (!deps.hasWslDistro()) return null;
  return { id: 'wsl', label: PROFILE_LABELS.wsl, command: resolved, args: [] };
}

/** POSIX：zsh（macOS 默认）。$SHELL 指向 zsh 时优先，再探常见绝对路径，最后 PATH */
function resolveZsh(deps: ShellProbeDeps): ShellProfile | null {
  if (depsPlatform(deps) === 'win32') return null;
  const candidates = [
    deps.env.SHELL?.endsWith('/zsh') ? deps.env.SHELL : '',
    '/bin/zsh',
    '/usr/bin/zsh',
    '/usr/local/bin/zsh',
    '/opt/homebrew/bin/zsh',
    deps.which('zsh') ?? ''
  ];
  const full = firstExisting(candidates, deps.exists);
  if (!full) return null;
  // -l：login shell，与 Terminal.app 一致（读 /etc/zprofile、~/.zprofile 拿用户 PATH）
  return { id: 'zsh', label: PROFILE_LABELS.zsh, command: full, args: ['-l'] };
}

/** POSIX：bash（多数 Linux 发行版默认）。$SHELL 指向 bash 时优先 */
function resolveBash(deps: ShellProbeDeps): ShellProfile | null {
  if (depsPlatform(deps) === 'win32') return null;
  const candidates = [
    deps.env.SHELL?.endsWith('/bash') ? deps.env.SHELL : '',
    '/bin/bash',
    '/usr/bin/bash',
    '/usr/local/bin/bash',
    '/opt/homebrew/bin/bash',
    deps.which('bash') ?? ''
  ];
  const full = firstExisting(candidates, deps.exists);
  if (!full) return null;
  return { id: 'bash', label: PROFILE_LABELS.bash, command: full, args: ['-l'] };
}

type ProfileResolver = (deps: ShellProbeDeps) => ShellProfile | null;

/** 核心解析：给定 deps 现算（测试注入与冷缓存兜底共用，不碰缓存）。
 * POSIX 平台 zsh/bash 排最前（后台 shell 任务取 profiles[0]，默认应为系统 shell） */
function resolveProfilesWith(d: ShellProbeDeps): ShellProfile[] {
  const posix: ProfileResolver[] = [resolveZsh, resolveBash];
  const windows: ProfileResolver[] = [
    resolvePowerShell,
    resolvePwsh,
    resolveCmd,
    resolveGitBash,
    resolveWsl
  ];
  const ordered = depsPlatform(d) === 'win32' ? [...windows, ...posix] : [...posix, ...windows];
  const out: ShellProfile[] = [];
  for (const resolve of ordered) {
    const p = resolve(d);
    if (p) out.push(p);
  }
  return out;
}

/**
 * 按需探测本机可用 Shell；不存在的配置档静默跳过。
 * 默认探测（不传 deps）走进程级缓存：昂贵项（wsl.exe 最坏 4s、PATH×PATHEXT 全扫）
 * 一次进程内不重复；冷缓存时同步兜底现算一次并顺手触发后台预热。
 */
export function listShellProfiles(deps: Partial<ShellProbeDeps> = {}): ShellProfile[] {
  if (!deps || Object.keys(deps).length === 0) {
    if (cachedProfiles) return cachedProfiles.map(cloneProfile);
    void warmProfiles();
    const d = defaultDeps();
    const resolved = resolveProfilesWith(d);
    // 有未确定探测时不固化残缺列表：本次照常返回，下次调用重新探测
    if (!d.indeterminate()) cachedProfiles = resolved;
    return resolved.map(cloneProfile);
  }
  return resolveProfilesWith({ ...defaultDeps(), ...deps });
}

/** 异步版：能 await 的调用方优先用它（冷启动不阻塞主线程） */
export async function listShellProfilesAsync(): Promise<ShellProfile[]> {
  if (cachedProfiles) return cachedProfiles.map(cloneProfile);
  const warmed = await warmProfiles();
  if (warmed.profiles.length > 0) return warmed.profiles.map(cloneProfile);
  // 预热失败（极罕见）：退回同步现算
  return listShellProfiles();
}

function cloneProfile(p: ShellProfile): ShellProfile {
  return { ...p, args: [...p.args] };
}

export function resolveShellLaunch(
  id: string,
  deps: Partial<ShellProbeDeps> = {}
): ResolvedLaunch {
  if (!isShellProfileId(id)) throw new Error(t('未知 Shell 配置档: {{id}}', { id }));
  const profile = listShellProfiles(deps).find((p) => p.id === id);
  if (!profile) throw new Error(t('本机未找到 Shell: {{name}}', { name: PROFILE_LABELS[id] }));
  return { command: profile.command, args: [...profile.args] };
}

/** 异步版 resolveShellLaunch：sessions 拉起 shell 会话用，避免冷缓存时同步探测 */
export async function resolveShellLaunchAsync(id: string): Promise<ResolvedLaunch> {
  if (!isShellProfileId(id)) throw new Error(t('未知 Shell 配置档: {{id}}', { id }));
  const profile = (await listShellProfilesAsync()).find((p) => p.id === id);
  if (!profile) throw new Error(t('本机未找到 Shell: {{name}}', { name: PROFILE_LABELS[id] }));
  return { command: profile.command, args: [...profile.args] };
}

// ---------- 进程级缓存与异步预热 ----------

/** 默认探测结果缓存（undefined = 尚未探测；null = 探过且无 Git Bash） */
let cachedGitBash: string | null | undefined;
let cachedProfiles: ShellProfile[] | null = null;
let warmPromise: Promise<WarmupOutcome> | null = null;

/**
 * 用户手工指定的 Git Bash 路径（null = 未指定/已清空）。
 * 写入方：ConfigManager 在加载/更新 AppConfig.shell.manualGitBashPath 时调用。
 */
let manualGitBashOverride: string | null = null;

/**
 * 设置/清除手工 Git Bash 路径；变化时作废探测缓存（含后台预热），下次探测重算。
 * 空串/undefined = 清除（回落自动探测）。
 */
export function setManualGitBashPath(raw: string | null | undefined): void {
  const next = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  if (next === manualGitBashOverride) return;
  manualGitBashOverride = next;
  cachedGitBash = undefined;
  cachedProfiles = null;
  warmPromise = null;
  // 告警去重也随缓存作废：用户改完设置后，同类瞬时错误应重新可见（而不是被旧记录吞掉）
  warnedExistsFailures.clear();
}

/** 当前手工指定值（未指定为 null；供设置页/诊断展示） */
export function getManualGitBashPath(): string | null {
  return manualGitBashOverride;
}

async function existsAsync(
  filePath: string,
  onIndeterminate?: () => void
): Promise<ProbeState> {
  try {
    await fsp.access(filePath);
    return 'yes';
  } catch (error) {
    const code = probeFailureCode(error);
    if (code === 'ENOENT') return 'no';
    // fsp.access 会真实 reject EMFILE/ENFILE 等：与同步探测同口径，未确定不固化
    warnIndeterminate(filePath, code);
    onIndeterminate?.();
    return 'unknown';
  }
}

/** defaultWhich 的异步版：fs.promises 扫 PATH×PATHEXT，不堵主线程；未确定结果不上报匹配 */
async function whichAsync(command: string, onIndeterminate?: () => void): Promise<string | null> {
  const pathEnv = process.env.PATH ?? '';
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)
      : [''];
  const names =
    process.platform === 'win32' && !path.extname(command)
      ? exts.map((e) => command + e.toLowerCase())
      : [command];
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if ((await existsAsync(full, onIndeterminate)) === 'yes') return full;
    }
  }
  return null;
}

/** wsl 发行版探测结果：失败时带错误码上报（不抛错），与「确定没有发行版」区分开 */
type WslDistroProbe = { ok: true; hasDistro: boolean } | { ok: false; code: string };

/** 异步探测 wsl 发行版；失败/超时返回 ok=false（按未确定处理），空输出才是确定的「无发行版」 */
function hasWslDistroAsync(): Promise<WslDistroProbe> {
  return new Promise((resolve) => {
    try {
      execFile(
        'wsl.exe',
        ['-l', '-q'],
        { encoding: 'buffer', timeout: 4000, windowsHide: true },
        (err, stdout) => {
          if (err) {
            resolve({ ok: false, code: probeFailureCode(err) });
            return;
          }
          const buf = typeof stdout === 'string' ? Buffer.from(stdout, 'utf16le') : stdout;
          resolve({ ok: true, hasDistro: wslDistroTextHasEntry(buf) });
        }
      );
    } catch (error) {
      resolve({ ok: false, code: probeFailureCode(error) });
    }
  });
}

/**
 * 异步探好昂贵事实（wsl / PATH×PATHEXT 扫描），再交给现有同步解析器：
 * 解析器剩余的少量定点 existsSync 可忽略，逻辑零复制。
 */
async function probeFactsDeps(): Promise<TrackedShellProbeDeps> {
  const commands = ['pwsh', 'cmd', 'wsl', 'git', 'bash'];
  let indeterminate = false;
  const markUnknown = () => {
    indeterminate = true;
  };
  const found = await Promise.all(commands.map((c) => whichAsync(c, markUnknown)));
  const whichMap = new Map<string, string | null>(commands.map((c, i) => [c, found[i] ?? null]));
  const wslPath = whichMap.get('wsl') ?? null;
  let wslOk = false;
  if (wslPath) {
    const probe = await hasWslDistroAsync();
    if (probe.ok) {
      wslOk = probe.hasDistro;
    } else {
      // wsl.exe 探测失败（超时/瞬时错误）不等于「没有发行版」：留诊断并按未确定处理
      warnIndeterminate(wslPath, probe.code);
      markUnknown();
    }
  }
  const existsMemo = new Map<string, boolean>();
  return {
    exists: (p: string) => {
      const memo = existsMemo.get(p);
      if (memo !== undefined) return memo;
      const probe = probeExists(p);
      if (probe === 'unknown') {
        // 未确定结果不进 existsMemo：同一路径在后续解析/下一次预热中可重新探测
        markUnknown();
        return false;
      }
      const value = probe === 'yes';
      existsMemo.set(p, value);
      return value;
    },
    which: (c) => whichMap.get(c) ?? defaultWhich(c, markUnknown),
    hasWslDistro: () => wslOk,
    env: process.env,
    platform: process.platform,
    manualGitBashPath: manualGitBashOverride,
    indeterminate: () => indeterminate
  };
}

/** 预热结果：settled=false 表示出现未确定/失败，缓存未写入，下一次调用需重试 */
interface WarmupOutcome {
  profiles: ShellProfile[];
  settled: boolean;
}

async function warmupProfilesOnce(): Promise<WarmupOutcome> {
  try {
    const deps = await probeFactsDeps();
    const profiles = resolveProfilesWith(deps);
    if (deps.indeterminate()) {
      // 有未确定探测：残缺列表只给本次调用，不固化（含 cachedGitBash）
      return { profiles, settled: false };
    }
    cachedProfiles = profiles;
    cachedGitBash = detectGitBashPathWith(deps);
    return { profiles, settled: true };
  } catch {
    // 预热失败不落缓存：后续同步调用按旧路径现算兜底，并允许下一次重试
    return { profiles: [], settled: false };
  }
}

function warmProfiles(): Promise<WarmupOutcome> {
  if (warmPromise) return warmPromise;
  const current = warmupProfilesOnce().then((outcome) => {
    // 未确定/失败不占住进程级缓存：清掉已完成的 promise，下一次重新探测；
    // 确定性结果（含「无可用 shell」空列表）继续命中缓存。
    if (!outcome.settled && warmPromise === current) warmPromise = null;
    return outcome;
  });
  warmPromise = current;
  return current;
}

// 模块加载即后台预热一次：进程内后续 shell 探测全部命中缓存，
// 主线程不再被 wsl.exe / PATH 扫描阻塞（同步 API 保留给无法 await 的调用方）
void warmProfiles();

export function shellProfileLabel(id: ShellProfileId): string {
  return PROFILE_LABELS[id];
}
