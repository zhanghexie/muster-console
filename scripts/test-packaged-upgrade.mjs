import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtemp, readFile, writeFile, mkdir, readdir, realpath, stat, rm } from 'node:fs/promises';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { pipeline } from 'node:stream/promises';
import verifyMacSigning, { prepareSelfSignedKeychain, readSelfSignedFingerprint } from './build-mac.mjs';

const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const esbuild = require('esbuild');
const root = path.resolve(import.meta.dirname, '..');
const kind = process.argv[2];
const localAdHoc = process.argv.includes('--adhoc');
const disposableMacIdentity = process.argv.includes('--self-signed-test');
const supported = process.platform === 'darwin' ? ['mac'] : process.platform === 'linux' ? ['appimage', 'deb'] : [];
if (!supported.includes(kind)) throw new Error(`Choose a supported upgrade fixture for ${process.platform}: ${supported.join(', ')}`);
if (disposableMacIdentity && (kind !== 'mac' || localAdHoc)) throw new Error('Use --self-signed-test only for the macOS fixture.');

const packageName = 'muster-console';
if (kind === 'deb' && process.env.MUSTER_UPGRADE_DISPOSABLE_VM !== '1') {
  throw new Error('The deb fixture requires an isolated VM because it installs muster-console with the system package manager.');
}

const temp = await mkdtemp(path.join(process.env.RUNNER_TEMP ?? tmpdir(), 'muster-upgrade-'));
const fixtureName = path.basename(temp).toLowerCase();
const bundleId = `com.zhanghexie.muster.upgrade-fixture.${fixtureName}`;
const fixture = path.join(temp, 'fixture');
const initial = path.join(temp, 'initial');
const latest = path.join(temp, 'latest');
const profile = path.join(temp, 'profile');
const report = path.join(temp, 'upgrade.jsonl');
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
const installedElectron = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
const hasInstalledElectron = fs.existsSync(path.join(installedElectron, 'version')) &&
  fs.readFileSync(path.join(installedElectron, 'version'), 'utf8').trim() === lock.packages['node_modules/electron'].version;
const assetPrefix = '/muster/upgrade/releases/download/v1.0.1/';

const server = createServer((request, response) => {
  void serve(request, response).catch(error => {
    console.error('[upgrade fixture server]', error);
    if (!response.headersSent) response.writeHead(error.code === 'ENOENT' ? 404 : 500);
    response.end();
  });
});

async function serve(request, response) {
  if (request.url === '/muster/upgrade/releases.atom') {
    response.end('<feed><entry><title>Fixture update</title><link href="/muster/upgrade/releases/tag/v1.0.1"/></entry></feed>');
    return;
  }
  if (request.url === '/api/v3/repos/muster/upgrade/releases/latest') {
    response.end(JSON.stringify({ tag_name: 'v1.0.1' }));
    return;
  }
  const url = new URL(request.url, 'http://127.0.0.1');
  const name = url.pathname.startsWith(assetPrefix) ? url.pathname.slice(assetPrefix.length) : '';
  if (!/^[-\w.]+$/.test(name)) {
    response.writeHead(404).end();
    return;
  }
  const file = path.join(latest, name);
  const { size } = await stat(file);
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) {
    response.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
    return;
  }
  response.setHeader('Content-Length', end - start + 1);
  if (range) response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  response.writeHead(range ? 206 : 200);
  if (request.method === 'HEAD') response.end();
  else await pipeline(fs.createReadStream(file, { start, end }), response);
}

async function packageVersion(version, output, host) {
  await writeFile(path.join(fixture, 'package.json'), JSON.stringify({
    name: kind === 'deb' ? packageName : fixtureName,
    version, description: 'Isolated desktop updater fixture', author: 'Muster <maintainers@example.invalid>',
    main: 'main.cjs', homepage: 'https://github.com/zhanghexie/muster-console'
  }));
  const target = { mac: 'zip', appimage: 'AppImage', deb: 'deb' }[kind];
  const selfSigned = kind === 'mac' && !localAdHoc && readSelfSignedFingerprint();
  await build({
    projectDir: fixture,
    targets: Platform.current().createTarget([target], Arch[process.arch]),
    publish: 'never',
    config: {
      appId: bundleId,
      productName: 'Muster Update Fixture',
      artifactName: 'Muster-Update-Fixture-${version}-${arch}.${ext}',
      electronVersion: lock.packages['node_modules/electron'].version,
      ...(hasInstalledElectron ? { electronDist: installedElectron } : {}),
      directories: { output },
      npmRebuild: false,
      files: ['main.cjs'],
      publish: { provider: 'github', owner: 'muster', repo: 'upgrade', protocol: 'http', host },
      mac: {
        notarize: false,
        ...(selfSigned ? { identity: '-', type: 'distribution', sign: path.join(root, 'scripts/build-mac.mjs') } : {}),
        ...(localAdHoc ? { identity: '-', hardenedRuntime: false } : {})
      },
      ...(selfSigned ? { afterSign: verifyMacSigning } : {}),
      ...(localAdHoc && kind === 'mac' ? { afterSign: ({ appOutDir }) => {
        // Only this disposable ad-hoc bundle uses an identifier-only requirement.
        const bundle = path.join(appOutDir, 'Muster Update Fixture.app');
        execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--requirements',
          `=designated => identifier "${bundleId}"`, bundle]);
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
      } } : {}),
      forceCodeSigning: kind === 'mac',
      linux: { category: 'Development', executableName: 'muster-update-fixture' }
    }
  });
}

function createTestSigningIdentity(directory) {
  const key = path.join(directory, 'key.pem');
  const certificate = path.join(directory, 'certificate.pem');
  const p12 = path.join(directory, 'fixture.p12');
  const config = path.join(directory, 'openssl.cnf');
  fs.writeFileSync(config, [
    '[req]', 'distinguished_name=subject', 'prompt=no', 'x509_extensions=usage',
    '[subject]', 'CN=Muster Upgrade Test', '[usage]', 'basicConstraints=critical,CA:FALSE',
    'keyUsage=critical,digitalSignature', 'extendedKeyUsage=critical,codeSigning', ''
  ].join('\n'));
  execFileSync('openssl', ['req', '-config', config, '-x509', '-newkey', 'rsa:2048',
    '-nodes', '-sha256', '-days', '2', '-keyout', key, '-out', certificate], { timeout: 15_000, stdio: 'pipe' });
  const password = randomBytes(24).toString('hex');
  execFileSync('openssl', ['pkcs12', '-export', '-inkey', key, '-in', certificate,
    '-out', p12, '-passout', 'env:MUSTER_FIXTURE_P12_PASSWORD',
    '-keypbe', 'PBE-SHA1-3DES', '-certpbe', 'PBE-SHA1-3DES', '-macalg', 'sha1'], {
    env: { ...process.env, MUSTER_FIXTURE_P12_PASSWORD: password }, timeout: 15_000, stdio: 'pipe'
  });
  return {
    CSC_LINK: p12,
    CSC_KEY_PASSWORD: password,
    MUSTER_MAC_SELF_SIGNED_SHA1: new X509Certificate(fs.readFileSync(certificate)).fingerprint.replaceAll(':', '')
  };
}

let debInstalled = false;
let succeeded = false;
let testSigningDir;
let cleanupSigning;
let signingKeychain;
let originalKeychains;
const userKeychains = () => execFileSync('/usr/bin/security', ['list-keychains', '-d', 'user'], {
  encoding: 'utf8', timeout: 10_000
}).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
try {
  if (disposableMacIdentity) {
    testSigningDir = await mkdtemp(path.join(tmpdir(), 'mac-upgrade-fixture-signing-'));
    Object.assign(process.env, createTestSigningIdentity(testSigningDir));
    originalKeychains = userKeychains();
  }
  if (kind === 'mac' && !localAdHoc) cleanupSigning = prepareSelfSignedKeychain(process.env);
  if (disposableMacIdentity) {
    signingKeychain = await realpath(process.env.CSC_KEYCHAIN);
    const visible = userKeychains();
    assert.ok(visible.includes(`"${signingKeychain}"`), 'the imported signing keychain is visible to macOS code signing');
    assert.ok(originalKeychains.every(item => visible.includes(item)), 'existing keychains remain visible while signing');
  }
  if (kind === 'deb') {
    const query = spawnSync('/usr/bin/dpkg-query', ['--show', packageName], { stdio: 'ignore' });
    if (query.error || query.status !== 1) throw new Error('The disposable VM must have no existing Muster Console package.');
  }
  await mkdir(fixture);
  await esbuild.build({
    entryPoints: [path.join(root, 'test/e2e/fixtures/updater-app.ts')],
    outfile: path.join(fixture, 'main.cjs'),
    bundle: true, platform: 'node', external: ['electron'],
    define: { FIXTURE_PROFILE: JSON.stringify(profile), FIXTURE_REPORT: JSON.stringify(report) }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${server.address().port}`;
  await packageVersion('1.0.0', initial, host);
  await packageVersion('1.0.1', latest, host);

  let executable;
  if (kind === 'mac') {
    const directory = (await readdir(initial)).find(name => name.startsWith('mac') && fs.statSync(path.join(initial, name)).isDirectory());
    executable = path.join(initial, directory, 'Muster Update Fixture.app', 'Contents', 'MacOS', 'Muster Update Fixture');
  } else if (kind === 'appimage') {
    const built = (await readdir(initial)).find(name => name.endsWith('.AppImage'));
    executable = path.join(temp, 'Muster Update Fixture.AppImage');
    await fs.promises.copyFile(path.join(initial, built), executable);
    await fs.promises.chmod(executable, 0o755);
  } else {
    const built = (await readdir(initial)).find(name => name.endsWith('.deb'));
    debInstalled = true;
    execFileSync('sudo', ['-n', 'apt-get', 'install', '-y', path.join(initial, built)], { stdio: 'inherit', timeout: 120_000 });
    executable = '/opt/Muster Update Fixture/muster-update-fixture';
  }
  const upgradeEnv = { ...process.env };
  for (const name of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_KEYCHAIN']) delete upgradeEnv[name];
  const runner = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test',
    'test/e2e/packaged-upgrade.spec.ts', '--retries=0'], {
    cwd: root,
    stdio: 'inherit',
    env: { ...upgradeEnv, MUSTER_UPGRADE_FIXTURE: JSON.stringify({ kind, executable, report, cache: path.join(temp, 'cache') }) }
  });
  const [code, signal] = await once(runner, 'exit');
  if (code !== 0) throw new Error(`Packaged upgrade failed (${signal ?? code})`);
  succeeded = true;
} finally {
  if (server.listening) {
    server.close();
    server.closeAllConnections();
  }
  try {
    cleanupSigning?.();
    if (signingKeychain) {
      const visible = userKeychains();
      assert.ok(!visible.includes(`"${signingKeychain}"`), 'cleanup removes the temporary signing keychain from the search list');
      assert.ok(originalKeychains.every(item => visible.includes(item)), 'cleanup preserves the original keychains');
    }
  } finally {
    if (testSigningDir) await rm(testSigningDir, { recursive: true, force: true });
  }
  if (debInstalled) {
    execFileSync('sudo', ['-n', '/usr/bin/dpkg', '--purge', packageName], { stdio: 'inherit', timeout: 120_000 });
    execFileSync('sudo', ['-n', 'chown', '-R', `${process.getuid()}:${process.getgid()}`, temp], { timeout: 10_000 });
  }
  if (succeeded) {
    await rm(temp, { recursive: true, force: true });
    if (kind === 'mac') {
      const caches = path.join(homedir(), 'Library', 'Caches');
      await rm(path.join(caches, `${fixtureName}-updater`), { recursive: true, force: true });
      await rm(path.join(caches, `${bundleId}.ShipIt`), { recursive: true, force: true });
    }
  } else console.error(`[upgrade fixture] evidence retained in ${temp}`);
}
