import assert from 'node:assert/strict';
import path from 'node:path';
import { buildMacReleaseInstallers, installReleaseDependencies } from '../scripts/release-build-retry.mjs';

const npm = 'fixture/npm-cli.js';
const ci = [npm, 'ci', '--no-audit', '--no-fund'];
const status = (exit, output = '') => ({ status: exit, output });
const npmError = code => status(1, `npm error code ${code}\r\nnpm error some details\r\n`);

{
  const outcomes = [npmError('ENOTFOUND'), status(0)];
  const waits = [];
  await installReleaseDependencies(ci.slice(2), {
    npm,
    run: async args => {
      assert.deepEqual(args, ci);
      return outcomes.shift();
    },
    pause: async wait => waits.push(wait),
  });
  assert.equal(outcomes.length, 0);
  assert.deepEqual(waits, [4_000]);
}

for (const failure of [npmError('E404'), npmError('EINTEGRITY'), status(3, 'npm ERR! code 3\nnetwork warning EAI_AGAIN')]) {
  let attempts = 0;
  await assert.rejects(installReleaseDependencies([], {
    npm,
    run: async () => { attempts++; return failure; },
    pause: () => assert.fail('permanent package errors must reach CI immediately'),
  }), { exitCode: failure.status });
  assert.equal(attempts, 1);
}

{
  let attempts = 0;
  const waits = [];
  await assert.rejects(installReleaseDependencies([], {
    npm,
    run: async () => { attempts++; return npmError('E503'); },
    pause: async wait => waits.push(wait),
  }), { code: 'E503', exitCode: 1 });
  assert.equal(attempts, 3);
  assert.deepEqual(waits, [4_000, 12_000]);
}

const args = ['electron-builder/cli.js', '--mac', 'dmg', 'zip', '--x64', '--publish', 'never'];
const app = path.resolve('release', 'mac', 'Muster Console.app');
const detach = "dmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn't eject \"disk2\"";
const busy = status(1, `${detach} - Resource busy\n`);
{
  const runs = [];
  const verified = [];
  const env = { MUSTER_RELEASE_MAC_APP: app };
  const code = await buildMacReleaseInstallers(args, {
    app, env,
    run: async (command, options) => {
      assert.equal(options, env);
      runs.push(command);
      return runs.length === 1 ? busy : status(0);
    },
    pause: async wait => assert.equal(wait, 5_000),
    verify: file => verified.push(file),
  });
  assert.equal(code, 0);
  assert.deepEqual(verified, [app]);
  assert.deepEqual(runs, [args, [...args, '--prepackaged', app]]);
}

for (const failure of [status(2, `${detach} - Input/output error\n`), status(3, 'codesign failed: Resource busy')]) {
  assert.equal(await buildMacReleaseInstallers(args, {
    app,
    run: async () => failure,
    pause: () => assert.fail('other build failures must not be retried'),
    verify: () => assert.fail('other build failures must preserve their diagnostic'),
  }), failure.status);
}

{
  let attempts = 0;
  assert.equal(await buildMacReleaseInstallers(args, {
    app,
    run: async () => { attempts++; return busy; },
    pause: async () => {},
    verify: () => {},
  }), 1);
  assert.equal(attempts, 2);
}

{
  let attempts = 0;
  await assert.rejects(buildMacReleaseInstallers(args, {
    app,
    run: async () => { attempts++; return busy; },
    pause: () => assert.fail('never reuse an app that fails verification'),
    verify: () => { throw new Error('invalid bundle signature'); },
  }), /invalid bundle signature/);
  assert.equal(attempts, 1);
}
console.log('release build retries: transient downloads and busy DMG detach only');
