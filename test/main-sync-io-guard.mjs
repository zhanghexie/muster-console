/**
 * 主进程热路径同步 I/O 防护回归：
 * 1. Codex CLI 异步发现 + 并发 Promise 去重 + (command, platform, PATH) TTL 缓存 + 跨平台（win32/darwin/linux）
 * 2. ipc/sessions.ts 使用 listShellProfilesAsync，以及异步调用方接入 async codex 解析
 * 3. turnChanges/tracker.ts 重复路径与已校验热路径不再重复触发 fs.realpathSync.native，且符号链接安全与碰撞语义等价
 * 运行: node test/main-sync-io-guard.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tmp = fs.mkdtempSync(path.join(root, '.tmp', 'main-sync-io-guard-'));
const compile = createSharedCompiler(root, path.join(tmp, 'compiled'));

const codexExe = await import(
  pathToFileURL(compile('main/agentSession/drivers/codex/executable.ts')).href
);
const nativeConfigState = await import(
  pathToFileURL(compile('main/agentSession/host/nativeConfigState.ts')).href
);
const { TurnChangeService } = await import(
  pathToFileURL(compile('main/turnChanges/service.ts')).href
);

try {
  // ── 1. Codex 异步发现：跨平台命令参数（win32 where.exe / darwin & linux which -a） ──
  codexExe.clearCodexExecutableCache();
  {
    const invocations = [];
    const winExe = 'C:\\tools\\codex.exe';
    const winShim = 'C:\\tools\\codex.cmd';
    const winRes = await codexExe.resolveCodexExecutableAsync({
      platform: 'win32',
      arch: 'x64',
      home: 'C:\\home',
      env: { PATH: 'C:\\empty-win' },
      packaged: true,
      isExecutable: (file) => file === winExe,
      execLookup: async (file, args, opts) => {
        invocations.push({ file, args, windowsHide: opts.windowsHide });
        return `${winShim}\r\nINFO: extra\r\n`;
      }
    });
    assert.deepEqual(winRes, { ok: true, executable: winExe, packaged: true });
    assert.deepEqual(invocations, [{ file: 'where.exe', args: ['codex'], windowsHide: true }]);
  }

  codexExe.clearCodexExecutableCache();
  for (const platform of ['darwin', 'linux']) {
    const invocations = [];
    const found = platform === 'darwin' ? '/opt/custom/bin/codex' : '/srv/custom/bin/codex';
    const res = await codexExe.resolveCodexExecutableAsync({
      platform,
      arch: platform === 'darwin' ? 'arm64' : 'x64',
      home: '/home/fixture',
      env: { PATH: `/empty-${platform}` },
      packaged: false,
      isExecutable: (file) => file === found,
      execLookup: async (file, args) => {
        invocations.push({ file, args });
        return `${found}\n`;
      }
    });
    assert.deepEqual(res, { ok: true, executable: found, packaged: false });
    assert.deepEqual(invocations, [{ file: 'which', args: ['-a', 'codex'] }]);
  }

  // ── 2. 并发 in-flight Promise 去重 + 正/负 TTL 缓存 + clearCodexExecutableCache ──
  codexExe.clearCodexExecutableCache();
  {
    let clock = 10_000;
    let execCalls = 0;
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const target = '/custom/dedupe/codex';
    const makeOpts = (extra = {}) => ({
      platform: 'linux',
      arch: 'x64',
      home: '/home/dedupe',
      env: { PATH: '/custom/dedupe-path' },
      packaged: true,
      now: () => clock,
      useCache: true,
      isExecutable: (file) => file === target,
      execLookup: async () => {
        execCalls++;
        await gate;
        return `${target}\n`;
      },
      ...extra
    });

    const concurrent = Array.from({ length: 5 }, () => codexExe.resolveCodexExecutableAsync(makeOpts()));
    release();
    const results = await Promise.all(concurrent);
    assert.equal(execCalls, 1, '5 次并发探测应合并为 1 次 execFile 调用');
    for (const r of results) {
      assert.deepEqual(r, { ok: true, executable: target, packaged: true });
    }

    // TTL 内再次异步探测与同步探测均命中共享缓存
    clock += codexExe.CODEX_EXECUTABLE_SUCCESS_TTL_MS - 1;
    assert.equal(await codexExe.resolveUserCodexExecutableAsync(makeOpts()), target);
    assert.equal(
      codexExe.resolveUserCodexExecutable({
        platform: 'linux',
        arch: 'x64',
        home: '/home/dedupe',
        env: { PATH: '/custom/dedupe-path' },
        now: () => clock,
        useCache: true,
        isExecutable: () => false,
        lookupOnPath: () => { throw new Error('缓存命中时不许再次探测'); }
      }),
      target,
      '同步版应共享异步预热好的缓存'
    );
    assert.equal(execCalls, 1);

    // 不同 PATH 分桶不串缓存
    let otherPathCalls = 0;
    const otherTarget = '/custom/other/codex';
    const other = await codexExe.resolveUserCodexExecutableAsync(makeOpts({
      env: { PATH: '/custom/other-path' },
      isExecutable: (file) => file === otherTarget,
      execLookup: async () => {
        otherPathCalls++;
        return `${otherTarget}\n`;
      }
    }));
    assert.equal(other, otherTarget);
    assert.equal(otherPathCalls, 1);

    // 超过成功 TTL（60s）后重新探测
    clock += 2;
    assert.equal(await codexExe.resolveUserCodexExecutableAsync(makeOpts()), target);
    assert.equal(execCalls, 2);

    // 手动 clearCodexExecutableCache 后立即失效重探
    codexExe.clearCodexExecutableCache();
    assert.equal(await codexExe.resolveUserCodexExecutableAsync(makeOpts()), target);
    assert.equal(execCalls, 3);
  }

  // ── 3. 失败短缓存（10s TTL）验证 ──
  codexExe.clearCodexExecutableCache();
  {
    let clock = 50_000;
    let missCalls = 0;
    const missOpts = () => ({
      platform: 'linux',
      arch: 'x64',
      home: '/home/miss',
      env: { PATH: '/missing/bin' },
      packaged: true,
      now: () => clock,
      useCache: true,
      isExecutable: () => false,
      execLookup: async () => {
        missCalls++;
        throw new Error('ENOENT');
      }
    });
    assert.deepEqual(await codexExe.resolveCodexExecutableAsync(missOpts()), { ok: false, packaged: true });
    assert.equal(missCalls, 1);
    clock += codexExe.CODEX_EXECUTABLE_FAILURE_TTL_MS - 1;
    assert.deepEqual(await codexExe.resolveCodexExecutableAsync(missOpts()), { ok: false, packaged: true });
    assert.equal(missCalls, 1, '失败 10s TTL 内应命中负缓存');
    clock += 2;
    assert.deepEqual(await codexExe.resolveCodexExecutableAsync(missOpts()), { ok: false, packaged: true });
    assert.equal(missCalls, 2, '超过失败 10s TTL 后应重新探测');
  }

  // ── 4. 真实文件系统路径异步发现 + 默认生产缓存共享 ──
  codexExe.clearCodexExecutableCache();
  {
    const realBin = path.join(tmp, 'real-bin');
    const realHome = path.join(tmp, 'real-home');
    fs.mkdirSync(realBin, { recursive: true });
    fs.mkdirSync(realHome, { recursive: true });
    const binName = process.platform === 'win32' ? 'codex.exe' : 'codex';
    const fakeBin = path.join(realBin, binName);
    // An installed desktop app can supply a CLI outside PATH (e.g. /Applications
    // on macOS). Give the real resolver a deterministic second candidate first.
    const fallback = path.join(realHome, '.local', 'bin', binName);
    fs.mkdirSync(path.dirname(fallback), { recursive: true });
    for (const file of [fakeBin, fallback]) {
      fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    }

    const env = { PATH: realBin };
    const found = await codexExe.resolveCodexExecutableAsync({ env, home: realHome, packaged: true });
    assert.deepEqual(found, { ok: true, executable: fakeBin, packaged: true });

    // 删除文件后，TTL 内同步调用仍命中缓存（不触发新探测），清缓存后立即感知删除
    fs.unlinkSync(fakeBin);
    assert.equal(codexExe.resolveUserCodexExecutable({ env, home: realHome }), fakeBin);
    codexExe.clearCodexExecutableCache();
    assert.equal(await codexExe.resolveUserCodexExecutableAsync({ env, home: realHome }), fallback);
    assert.equal(codexExe.resolveUserCodexExecutable({ env, home: realHome }), fallback);

    // A missing CLI is meaningful only when all discovery sources are isolated.
    fs.unlinkSync(fallback);
    codexExe.clearCodexExecutableCache();
    assert.equal(
      await codexExe.resolveUserCodexExecutableAsync({
        env, home: realHome, lookupOnPath: () => [],
        isExecutable: file => (file === fakeBin || file === fallback) && fs.existsSync(file)
      }),
      null
    );
  }

  // ── 5. 静态与接线守卫：ipc/sessions.ts 使用 listShellProfilesAsync，异步调用方切换完成 ──
  {
    const sessionsSrc = fs.readFileSync(path.join(root, 'src/main/ipc/sessions.ts'), 'utf8');
    assert.match(sessionsSrc, /listShellProfilesAsync/, 'ipc/sessions.ts 应引入并调用 listShellProfilesAsync');
    assert.doesNotMatch(
      sessionsSrc,
      /\blistShellProfiles\s*\(/,
      'ipc/sessions.ts 不得再同步调用 listShellProfiles()'
    );
    assert.match(sessionsSrc, /handle\(\s*'shell:listProfiles'[\s\S]*?listShellProfilesAsync\(\)/);
    assert.match(sessionsSrc, /handle\(\s*'shell:getInfo'[\s\S]*?await\s+listShellProfilesAsync\(\)/);

    const quotaSrc = fs.readFileSync(path.join(root, 'src/main/usage/nativeHarnessQuota.ts'), 'utf8');
    assert.match(quotaSrc, /resolveCodexExecutableAsync/);

    const availSrc = fs.readFileSync(path.join(root, 'src/main/runtime/availability.ts'), 'utf8');
    assert.match(availSrc, /await\s+resolveUserCodexExecutableAsync/);

    const npmSrc = fs.readFileSync(path.join(root, 'src/main/ipc/runtimeNpmTools.ts'), 'utf8');
    assert.match(npmSrc, /resolveUserCodexExecutableAsync/);
    assert.match(npmSrc, /allowSyncPathLookup:\s*false/, 'runtimeNpmTools.ts 同步 definition() 禁止触发同步 where/which');
    assert.match(
      npmSrc,
      /isCodexInstall[\s\S]*clearCodexExecutableCache\(\)[\s\S]*await resolveUserCodexExecutableAsync\(\)/,
      'runtimeNpmTools.ts 必须在 install 结束后异步清缓存并预热，再放行 verifying 同步 definition()'
    );
    assert.doesNotMatch(
      npmSrc,
      /progress\.operation\?\.phase === 'verifying'[\s\S]*clearCodexExecutableCache\(\)/,
      'runtimeNpmTools.ts 不得在 verifying 同步回调里冷清缓存导致紧随其后的 definition() 走冷探测'
    );

    const driverSrc = fs.readFileSync(path.join(root, 'src/main/agentSession/drivers/codex/driver.ts'), 'utf8');
    assert.match(driverSrc, /resolveCodexExecutableAsync/);
    assert.doesNotMatch(driverSrc, /await\s+resolveCodexExecutable\(/);
    assert.match(driverSrc, /async prewarmNativeConfigVersion\(/, 'codex/driver.ts 必须提供异步预热 helper');
    assert.match(driverSrc, /resolveUserCodexExecutable\(\{\s*allowSyncPathLookup:\s*false\s*\}\)/, 'codex/driver.ts nativeConfigVersion 不得触发同步 where/which');

    const connSrc = fs.readFileSync(path.join(root, 'src/main/agentSession/host/connection.ts'), 'utf8');
    assert.match(connSrc, /await nativeConfigIdentityAsync\(host,\s*session\)/, 'connection.ts 必须在获取 nativeConfigIdentity 前异步预热 Codex 缓存');
    assert.match(connSrc, /await prewarmNativeConfigIdentity\(host,\s*current\)/, 'connection.ts onNativePermissionRestore 也必须先异步预热');
  }

  // ── 5b. P1-15 冷缓存运行时守卫：allowSyncPathLookup:false + nativeConfigIdentityAsync + npmTools 安装后预热 ──
  codexExe.clearCodexExecutableCache();
  {
    // Use the same cache key for the miss and prewarm. A real host may have a
    // system-wide CLI even with an empty PATH and a fresh home directory.
    const coldOptions = {
      home: path.join(tmp, 'cold-home'),
      env: { PATH: path.join(tmp, 'empty-bin') }, useCache: true
    };

    // (1) allowSyncPathLookup: false 在冷缓存未找到时绝不调用同步 where/which，也不污染负缓存
    const coldMiss = codexExe.resolveUserCodexExecutable({
      ...coldOptions,
      isExecutable: () => false,
      allowSyncPathLookup: false
    });
    assert.equal(coldMiss, null);

    let asyncLookupCalls = 0;
    const discoveredViaAsyncWhere = path.join(tmp, 'prewarmed', process.platform === 'win32' ? 'codex.exe' : 'codex');
    const warmed = await codexExe.resolveUserCodexExecutableAsync({
      ...coldOptions,
      isExecutable: (file) => file === discoveredViaAsyncWhere,
      execLookup: async () => {
        asyncLookupCalls += 1;
        return `${discoveredViaAsyncWhere}\n`;
      }
    });
    assert.equal(warmed, discoveredViaAsyncWhere);
    assert.equal(asyncLookupCalls, 1, '此前 allowSyncPathLookup:false 不得污染缓存阻止异步探测');

    // (2) 异步预热后，同步 resolveUserCodexExecutable({ allowSyncPathLookup: false }) 与普通版均直接命中热缓存
    assert.equal(
      codexExe.resolveUserCodexExecutable({
        ...coldOptions,
        allowSyncPathLookup: false,
        isExecutable: () => { throw new Error('热缓存命中时不许再做同步文件扫描'); },
        lookupOnPath: () => { throw new Error('热缓存命中时不许再调同步 where/which'); }
      }),
      discoveredViaAsyncWhere
    );

    // (3) nativeConfigIdentityAsync 路径：冷缓存下先异步预热，再调用同步 nativeConfigVersion()，零同步 where/which
    codexExe.clearCodexExecutableCache();
    const callSeq = [];
    const mockHost = {
      drivers: {
        get(id) {
          if (id !== 'codex-gui') return undefined;
          return {
            async prewarmNativeConfigVersion() {
              callSeq.push('prewarm-async');
              await codexExe.resolveUserCodexExecutableAsync({
                platform: 'linux',
                arch: 'x64',
                home: '/home/p1-15-conn',
                env: { PATH: '/empty/p1-15-conn' },
                useCache: true,
                isExecutable: (f) => f === '/opt/conn/codex',
                execLookup: async () => '/opt/conn/codex\n'
              });
            },
            nativeConfigVersion() {
              callSeq.push('sync-version');
              const exe = codexExe.resolveUserCodexExecutable({
                platform: 'linux',
                arch: 'x64',
                home: '/home/p1-15-conn',
                env: { PATH: '/empty/p1-15-conn' },
                useCache: true,
                allowSyncPathLookup: false,
                isExecutable: () => { throw new Error('预热后 nativeConfigVersion 不得再走同步扫描'); },
                lookupOnPath: () => { throw new Error('预热后 nativeConfigVersion 不得再调同步 where/which'); }
              });
              return `codex:${exe}`;
            }
          };
        },
        values() { return [][Symbol.iterator](); }
      }
    };
    const identity = await nativeConfigState.nativeConfigIdentityAsync(mockHost, {
      runtime: 'codex-gui',
      cwd: '/work'
    });
    assert.deepEqual(callSeq, ['prewarm-async', 'sync-version']);
    assert.equal(identity.version, 'codex:/opt/conn/codex');

    // (4) runtimeNpmTools 路径模拟：install 后清缓存并先异步预热，verifying 紧接同步 definition() 零同步 where/which
    codexExe.clearCodexExecutableCache();
    const installedPath = '/opt/npm-global/bin/codex';
    let postInstallPrewarmed = false;
    const simulatedInstallThenVerify = async () => {
      // 模拟 install 前先异步预热（未安装 -> 负缓存）
      await codexExe.resolveUserCodexExecutableAsync({
        platform: 'linux',
        arch: 'x64',
        home: '/home/p1-15-npm',
        env: { PATH: '/empty/p1-15-npm' },
        useCache: true,
        isExecutable: () => false,
        execLookup: async () => ''
      });
      // 模拟 wrapped run: install 结束后清缓存并立即异步预热
      codexExe.clearCodexExecutableCache();
      const refreshed = await codexExe.resolveUserCodexExecutableAsync({
        platform: 'linux',
        arch: 'x64',
        home: '/home/p1-15-npm',
        env: { PATH: '/empty/p1-15-npm' },
        useCache: true,
        isExecutable: (f) => f === installedPath,
        execLookup: async () => `${installedPath}\n`
      });
      postInstallPrewarmed = refreshed === installedPath;
      // 模拟 npmTools.ts verifying 阶段紧接同步调用 definition()
      return codexExe.resolveUserCodexExecutable({
        platform: 'linux',
        arch: 'x64',
        home: '/home/p1-15-npm',
        env: { PATH: '/empty/p1-15-npm' },
        useCache: true,
        allowSyncPathLookup: false,
        isExecutable: () => { throw new Error('verifying 阶段 definition() 必须命中热缓存'); },
        lookupOnPath: () => { throw new Error('verifying 阶段 definition() 绝不许走同步 where/which'); }
      });
    };
    assert.equal(await simulatedInstallThenVerify(), installedPath);
    assert.equal(postInstallPrewarmed, true);
  }

  // ── 6. turnChanges/tracker.ts：重复路径与热路径不重复触发 fs.realpathSync.native，符号链接与碰撞语义等价 ──
  {
    const work = path.join(tmp, 'tc-work');
    const outside = path.join(tmp, 'tc-outside');
    const alias = path.join(tmp, 'tc-alias');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(work, 'a.txt'), 'init-a\n');
    fs.writeFileSync(path.join(work, 'b.txt'), 'init-b\n');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret\n');
    fs.symlinkSync(outside, path.join(work, 'escape-link'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.symlinkSync(work, alias, process.platform === 'win32' ? 'junction' : 'dir');

    const service = new TurnChangeService(path.join(tmp, 'tc-store'));
    const origNative = fs.realpathSync.native;
    let realpathCalls = [];
    const wrapRealpath = () => {
      realpathCalls = [];
      fs.realpathSync.native = function patchedNative(p, ...rest) {
        realpathCalls.push(String(p));
        return origNative.call(this, p, ...rest);
      };
    };
    const restoreRealpath = () => {
      fs.realpathSync.native = origNative;
    };

    try {
      const t1 = service.begin('gui:t1', 'm1', work, [work]);
      await t1.ready;

      // 6a. 直接重复 touch 同一路径 20 次：仅首次解析 1 次 realpathSync.native，后续全部命中 tracker 实例缓存
      const directFile = path.join(work, 'a.txt');
      wrapRealpath();
      for (let i = 0; i < 20; i++) {
        t1.touch(directFile);
      }
      restoreRealpath();
      assert.equal(
        realpathCalls.length,
        1,
        `重复 touch 同一路径 20 次只应调用 1 次 realpathSync.native（实际=${realpathCalls.length}）`
      );

      // 6b. 经过 PathCapture.toolStart 校验并录入 capture.files 后，tracker.touch 不再额外触发 realpathSync.native
      const bFile = path.join(work, 'b.txt');
      await t1.toolStart('w1', 'write', { path: 'b.txt', content: 'next-b\n' }, undefined, true);
      wrapRealpath();
      t1.touch(bFile);
      t1.touch(bFile);
      restoreRealpath();
      assert.equal(realpathCalls.length, 0, '已由 PathCapture 校验的文件在 tracker.touch 中不得再调用 realpathSync.native');
      fs.writeFileSync(bFile, 'next-b\n');
      await t1.toolEnd('w1', true, undefined, true);

      // 6c. 符号链接越界安全校验语义 100% 等价：越界链接仍被拒绝
      await t1.toolStart('esc', 'write', { path: 'escape-link/secret.txt', content: 'pwned' }, undefined, true);
      await t1.toolEnd('esc', true, undefined, true);
      assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'outside-secret\n');

      // 6d. 符号链接根别名（alias -> work）跨会话并发编辑碰撞检测语义 100% 等价
      const collisions = [];
      service.setCollisionHandler((c) => collisions.push(c));
      const t2 = service.begin('gui:t2', 'm2', alias, [alias]);
      await t2.ready;
      await t2.toolStart('w2', 'write', { path: 'b.txt', content: 'peer-b\n' }, undefined, true);
      assert.equal(collisions.length, 1, '通过符号链接别名编辑同一物理文件仍必须触发碰撞记录');
      assert.equal(t1.summary.concurrentEdits?.[0]?.path, 'b.txt');
      assert.equal(t2.summary.concurrentEdits?.[0]?.path, 'b.txt');
      fs.writeFileSync(path.join(alias, 'b.txt'), 'peer-b\n');
      await t2.toolEnd('w2', true, undefined, true);

      const s1 = await t1.finish();
      const s2 = await t2.finish();
      assert.equal(s1.files.some((f) => f.path.includes('escape-link')), false, '越界链接文件不得纳入审阅结果');
      assert.equal(s1.files.find((f) => f.path === 'b.txt')?.revertible, false, '碰撞文件不可自动回退');
      assert.equal(s2.files.find((f) => f.path === 'b.txt')?.revertible, false, '碰撞对端文件不可自动回退');
    } finally {
      restoreRealpath();
      service.dispose();
    }
  }

  console.log('main-sync-io-guard: ok');
} finally {
  codexExe.clearCodexExecutableCache();
  assert.equal(path.dirname(tmp), path.join(root, '.tmp'));
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
