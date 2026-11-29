/** Actual Windows PowerShell profile: direct ConPTY versus the production held owner. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';
import { loadOwnedPtyFixture, runPtyFixtureChild } from './helpers/owned-pty-fixture.mjs';
if (process.platform !== 'win32') { console.log('interactive-powershell-owner: Windows-only native control test'); process.exit(0); }
const require = createRequire(import.meta.url);
if (!process.argv.includes('--host-child')) {
  for (const [label, executable] of [['Node', process.execPath], ['Electron', require('electron')]]) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    if (label === 'Electron') env.ELECTRON_RUN_AS_NODE = '1';
    await runPtyFixtureChild(import.meta.url, `interactive-powershell-owner: OK (${label},`,
      { executable, args: ['--host-child', label], env, timeoutMs: 45000 });
  }
} else {
  await check(process.argv.at(-1));
}

async function check(label) {
  assert.equal(Boolean(process.versions.electron), label === 'Electron', 'exercise the requested host binary');
  await using fixture = createTemporaryFixture('powershell-owner-');
  const folder = fixture.path;
  const { load, pty, createManager, createOwner, disposePtyAsync } = await loadOwnedPtyFixture(fixture, path.join(folder, 'compiled'));
  const { resolveShellLaunchAsync } = await load('main/shell/profiles.ts');
  const launch = await resolveShellLaunchAsync('powershell');
  const events = [], stamp = (name, value) => events.push({ at: Date.now(), name, value });
  const until = async (predicate, label) => { const end = Date.now() + 10000; while (!predicate()) { if (Date.now() > end) throw Error(label); await new Promise(resolve => setTimeout(resolve, 10)); } };
  const manager = createManager(fixture, options => {
    const owner = createOwner({ ...options,
      commandExited: code => { stamp('commandExited', code); options.commandExited?.(code); } });
    owner.ready.then(() => stamp('ready'), error => stamp('readyRejected', error.message)); return owner;
  });
  manager.onData = (_id, data) => stamp('data', data); manager.onExit = (_id, code) => stamp('nativeExit', code);
  const direct = pty.spawn(launch.command, launch.args, { cwd: folder, env: process.env, cols: 100, rows: 30, name: 'xterm' });
  let directOutput = '', directExitCode;
  direct.onData(data => { directOutput += data; }); direct.onExit(({ exitCode }) => { directExitCode = exitCode; });
  const outputWorker = direct._agent?._conoutSocketWorker?._worker;
  let closingDirect;
  const closeDirect = () => closingDirect ??= (async () => {
    if (directExitCode === undefined) direct.write('exit 0\r');
    await until(() => directExitCode !== undefined, 'direct shell did not exit');
    disposePtyAsync(direct, true);
    assert.equal(typeof outputWorker?.once, 'function', 'expected a native ConPTY output worker');
    await until(() => outputWorker.threadId === -1, 'direct ConPTY output worker did not close');
  })();
  fixture.defer(closeDirect);
  try {
    direct.write("[Console]::WriteLine('DIRECT_'+'READY')\r");
    await until(() => directOutput.includes('DIRECT_READY'), 'direct PowerShell profile never accepted input');
    stamp('directReady'); await closeDirect();
    assert.equal(directExitCode, 0);
    const argv = ['', 'space value', 'quote"value', 'C:\\末尾\\', '%literal%', '& | > ^'];
    const argvFile = path.join(folder, 'argv.json');
    const argvOwner = createOwner({ launch: { command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(argvFile)},JSON.stringify(process.argv.slice(1)));`, ...argv] },
      cwd: folder, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, assertCurrent() {},
      spawn(bootstrap) {
        const proc = pty.spawn(bootstrap.command, bootstrap.args, { cwd: folder, cols: 100, rows: 30, env: { ...process.env, ...bootstrap.env } });
        proc.onData(() => {}); return proc;
      }
    });
    fixture.defer(() => argvOwner.close());
    await argvOwner.ready; assert.equal(await argvOwner.completed, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(argvFile, 'utf8')), argv, 'native argv must preserve empty, quotes, trailing backslashes, Unicode and shell metacharacters on both hosts');
    let failedOutput = '', missingRoot;
    const missingOwner = createOwner({ launch: { command: path.join(folder, 'missing-executable.exe'), args: [] },
      cwd: folder, env: { ...process.env }, assertCurrent() {},
      spawn(bootstrap) {
        const proc = pty.spawn(bootstrap.command, bootstrap.args, { cwd: folder, cols: 100, rows: 30, env: { ...process.env, ...bootstrap.env } });
        missingRoot = proc.pid; proc.onData(data => { failedOutput += data; }); return proc;
      }
    });
    fixture.defer(() => missingOwner.close());
    await assert.rejects(missingOwner.ready, /Windows interactive command startup failed/);
    await missingOwner.close();
    assert.throws(() => process.kill(missingRoot, 0), { code: 'ESRCH' }, 'failed command startup still confirms root/container/native/output-worker closure');
    assert.doesNotMatch(failedOutput, /Windows interactive console bootstrap failed|InvalidOperationException|HasExited/, 'missing executable must preserve its first startup error without a secondary unassociated-process exception');
    const generation = await manager.spawn('shell', launch, folder, 100, 30); stamp('managerCommitted', generation);
    manager.write('shell', "[Console]::WriteLine('OWNED_'+'READY')\r");
    await until(() => manager.getBuffer('shell')?.includes('OWNED_READY'), 'owned PowerShell profile never accepted input');
    assert.equal(manager.isRunning('shell'), true);
    manager.resize('shell', 111, 33);
    manager.write('shell', "[Console]::WriteLine('BUSY_'+'START'); Start-Sleep -Seconds 60\r");
    await until(() => manager.getBuffer('shell')?.includes('BUSY_START'), 'cooked shell did not enter its command');
    const beforeInterrupt = manager.getBuffer('shell').length;
    manager.write('shell', '\x03');
    await until(() => manager.getBuffer('shell')?.slice(beforeInterrupt).includes('PS '), 'Ctrl+C did not restore the interactive prompt');
    manager.write('shell', "[Console]::WriteLine('AFTER_'+'INTERRUPT')\r");
    await until(() => manager.getBuffer('shell')?.includes('AFTER_INTERRUPT'), 'Ctrl+C did not return control to the same shell');
    assert.equal(manager.isRunning('shell'), true, 'Ctrl+C must not kill the held leader or interactive shell');
    manager.write('shell', 'exit 23\r'); await until(() => manager.entries.get('shell')?.status === 'exited', 'owned shell did not confirm native exit');
    assert.equal(manager.entries.get('shell').exitCode, 23);
    console.log(`interactive-powershell-owner: OK (${label}, real profile, direct/owned ConPTY, cooked input/Ctrl+C/exit)`);
  } catch (error) { console.error(JSON.stringify({ directOutput, events })); throw error; }
}
