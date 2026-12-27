import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { activateDirectRelease, buildDirectRelease, directBuildCommands, directBuildEnvironment, planDirectRelease, readSignedRelease, verifyDirectRelease } from './android-direct-release.mjs';
import { androidReleaseHttpsFixture } from './android-release-https-fixture.mjs';
import { hashAndroidApk, manifestHeader, matchesAndroidDigests, parseReleaseOptions, readApkUpdateChannel, readVerifiedApkInfo, verifyApkElfAlignment, verifyApkRuntime, verifyApkGitHubRepository, verifyApkUpdateChannels } from './android-release.mjs';
import { stageAndroidOriginAsset } from './android-release-origin.mjs';

const fingerprint = 'ab'.repeat(32);
const badging = "package: name='com.muster.mobile' versionCode='22' versionName='0.2.2'";
const verification = `Verifies
Verified using v2 scheme (APK Signature Scheme v2): true
Number of signers: 1
Signer #1 certificate DN: CN=Muster Android Distribution
Signer #1 certificate SHA-256 digest: ${fingerprint}
`;
const argumentsFor = (path) => ['--apk', '/tmp/release.apk', '--apk-path', path, '--previous-version-code', '21', '--output', '/tmp/latest.jws'];

test('manifest uses the installed application RSA signer and a later Android version', () => {
  assert.deepEqual(readVerifiedApkInfo(badging, verification, 21), {
    versionCode: 22, versionName: '0.2.2', signerSha256: fingerprint,
  });
  assert.deepEqual(JSON.parse(Buffer.from(manifestHeader, 'base64url').toString('ascii')), {
    alg: 'RS256', typ: 'MUSTER-ANDROID-UPDATE',
  });
  assert.throws(() => readVerifiedApkInfo(badging, verification, 22), /increased Android version code/);
  assert.throws(() => readVerifiedApkInfo(badging.replace('com.muster.mobile', 'other.app'), verification, 0), /must be Muster/);
});

test('release verification rejects debug signatures, multiple signers and unverified APKs', () => {
  assert.throws(() => readVerifiedApkInfo(badging, verification.replace('Muster Android Distribution', 'Android Debug'), 21), /non-debug/);
  assert.throws(() => readVerifiedApkInfo(badging, verification.replace('signers: 1', 'signers: 2'), 21), /one permanent/);
  assert.throws(() => readVerifiedApkInfo(badging, verification.replace('v2): true', 'v2): false'), 21), /verified v2/);
});

test('manifest assets must use fixed HTTPS paths and explicit previous versions', () => {
  assert.equal(parseReleaseOptions(argumentsFor('/android/Muster.apk')).previousVersionCode, 21);
  for (const path of ['https://elsewhere.test/Muster.apk', '//elsewhere.test/Muster.apk', '/android/../Muster.apk', '/Muster.apk?key=abc']) {
    assert.throws(() => parseReleaseOptions(argumentsFor(path)), /same HTTPS origin/);
  }
  assert.throws(() => parseReleaseOptions(['--apk', 'one.apk', ...argumentsFor('/Muster.apk')]), /exactly once/);
});

const channelUrl = 'https://android.test/android/latest.jws';
const betaChannelUrl = 'https://android.test/android/beta.jws';
const androidUpdateMetadata = (indent = '') => [
  `${indent}      E: meta-data (line=95)`,
  `${indent}        A: android:name(0x01010003)="expo.modules.musterandroidupdater.RELEASE_URL"`,
  `${indent}        A: android:value(0x01010024)="${channelUrl}"`,
].join('\n');

test('direct release accepts only a unique application-level update endpoint in the signed APK', () => {
  const app = '    E: application (line=80)\n';
  const activity = '      E: activity (line=91)\n';
  assert.equal(readApkUpdateChannel(app + activity + androidUpdateMetadata('  ')), null);
  assert.equal(readApkUpdateChannel(app + androidUpdateMetadata()), channelUrl);
  assert.equal(readApkUpdateChannel(app + androidUpdateMetadata() + '\n' + androidUpdateMetadata()), null);
});

test('two-channel builds require the signed APK to embed the exact stable and Beta endpoints', () => {
  const stable = '    E: application (line=80)\n' + androidUpdateMetadata();
  const beta = '\n' + androidUpdateMetadata().replace('updater.RELEASE_URL', 'updater.BETA_RELEASE_URL').replace(channelUrl, betaChannelUrl);
  assert.doesNotThrow(() => verifyApkUpdateChannels(stable, channelUrl));
  assert.doesNotThrow(() => verifyApkUpdateChannels(stable + beta, channelUrl, betaChannelUrl));
  assert.throws(() => verifyApkUpdateChannels(stable + beta, channelUrl), /planned direct update URLs/);
  assert.throws(() => verifyApkUpdateChannels(stable, channelUrl, betaChannelUrl), /planned direct update URLs/);
  assert.throws(() => verifyApkUpdateChannels(stable + beta + beta, channelUrl, betaChannelUrl), /planned direct update URLs/);
  assert.throws(() => verifyApkUpdateChannels(stable + beta, channelUrl, channelUrl), /planned direct update URLs/);
});

test('GitHub APK metadata identifies only the configured repository', () => {
  const app = '    E: application (line=80)\n';
  const repository = 'zhanghexie/muster-console';
  const github = androidUpdateMetadata().replace('updater.RELEASE_URL', 'updater.GITHUB_REPOSITORY').replace(channelUrl, repository);
  assert.doesNotThrow(() => verifyApkGitHubRepository(app + github, repository));
  assert.throws(() => verifyApkGitHubRepository(app, repository), /planned GitHub/);
  assert.throws(() => verifyApkGitHubRepository(app + github, 'other/muster-console'), /planned GitHub/);
  assert.throws(() => verifyApkGitHubRepository(app + github + '\n' + github, repository), /planned GitHub/);
  assert.throws(() => verifyApkGitHubRepository(app + github + '\n' + androidUpdateMetadata(), repository), /direct update URLs/);
});

test('direct release rejects development APKs and APKs missing the native runtime or private installer', () => {
  const manifest = [
    '    E: application (line=80)',
    androidUpdateMetadata(),
    '      E: receiver (line=110)',
    '        A: android:name(0x01010003)="expo.modules.musterandroidupdater.UpdateInstallReceiver"',
    '        A: android:exported(0x01010010)=(type 0x12)0x0',
  ].join('\n');
  const paths = ['assets/index.android.bundle', 'classes.dex', ...['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'].flatMap(abi =>
    ['libhermesvm.so', 'libreactnative.so', 'libjingle_peerconnection_so.so'].map(file => `lib/${abi}/${file}`))].join('\n');
  assert.doesNotThrow(() => verifyApkRuntime(badging, manifest, paths));
  assert.throws(() => verifyApkRuntime(badging, manifest, paths.replace('assets/index.android.bundle', 'assets/debug.bundle')),
    /standalone.*JavaScript/);
  assert.throws(() => verifyApkRuntime(badging, manifest, paths.replace('lib/armeabi-v7a/libjingle_peerconnection_so.so', '')),
    /armeabi-v7a/);
  assert.throws(() => verifyApkRuntime(badging, manifest.replace('0x12)0x0', '0x12)0xffffffff'), paths),
    /private Android update receiver/);
  assert.throws(() => verifyApkRuntime(badging, manifest.replace('      E: receiver', '      E: activity'), paths),
    /private Android update receiver/);
  assert.throws(() => verifyApkRuntime(badging + '\napplication-debuggable\n', manifest, paths), /non-debuggable/);
  assert.throws(() => verifyApkRuntime(badging, manifest.replace(androidUpdateMetadata(),
    '      A: android:testOnly(0x01010272)=(type 0x12)0xffffffff\n' + androidUpdateMetadata()), paths), /non-test/);
});

const signer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const trust = { key: signer.publicKey, fingerprint };
const version = {
  format: 1, packageName: 'com.muster.mobile', signerSha256: fingerprint, versionName: '0.2.1',
  versionCode: 29, apkPath: '/android/Muster.apk', sizeBytes: 4096, sha256: 'cc'.repeat(32),
};

function signedManifest(release, privateKey = signer.privateKey) {
  const input = manifestHeader + '.' + Buffer.from(JSON.stringify(release)).toString('base64url');
  return Buffer.from(input + '.' + sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url') + '\n');
}

test('signed block map matches the Android vector across unaligned stream reads and covers the tail with the APK digest', async () => {
  const apk = Buffer.alloc(1_048_576 + 131);
  for (let i = 0; i < apk.length; i++) apk[i] = (i % 251 + Math.floor(i / 16384)) % 256;
  const chunks = [apk.subarray(0, 13), apk.subarray(13, 524292), apk.subarray(524292)];
  const computed = await hashAndroidApk(chunks, apk.length);
  assert.deepEqual(computed, {
    sha256: digest(apk),
    blockMapV1: { blockBytes: 524288, hashes: 'k9sjRs46bM8e7MdKYrE149QdHZo27DmvZ9uogbpXQBg' },
  });
  const release = readSignedRelease(signedManifest({ ...version, sizeBytes: apk.length, ...computed }), trust);
  assert.ok(matchesAndroidDigests(release, computed));
  assert.ok(matchesAndroidDigests({ ...release, blockMapV1: undefined }, computed));
  assert.equal(matchesAndroidDigests({ ...release, blockMapV1: { ...release.blockMapV1, hashes: 'corrupt' } }, computed), false);
  apk[apk.length - 1] ^= 1;
  const changed = await hashAndroidApk([apk], apk.length);
  assert.deepEqual(changed.blockMapV1, computed.blockMapV1);
  assert.equal(matchesAndroidDigests(release, changed), false);
  await assert.rejects(hashAndroidApk([apk], apk.length + 1), /changed during verification/);
  await assert.rejects(hashAndroidApk([apk], apk.length - 1), /changed during verification/);
});

test('the largest block map fits the existing signed manifest limit', async () => {
  const block = Buffer.alloc(524288, 123);
  const sizeBytes = block.length * 384;
  const computed = await hashAndroidApk(Array(384).fill(block), sizeBytes);
  assert.equal(Buffer.from(computed.blockMapV1.hashes, 'base64url').length, 384 * 16);
  const manifest = signedManifest({ ...version, sizeBytes, ...computed });
  assert.ok(manifest.length < 16_384);
  assert.ok(matchesAndroidDigests(readSignedRelease(manifest, trust), computed));
});

test('release planning derives the next version only from the authenticated prior manifest', async () => {
  const previousManifest = signedManifest(version);
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-release-plan-'));
  const previousFile = join(directory, 'previous.jws');
  try {
    await writeFile(previousFile, previousManifest);
    const plan = await planDirectRelease({ url: channelUrl, trust, versionName: '0.2.2', previousFile });
    assert.equal(plan.versionCode, 30);
    assert.equal(plan.previousManifest, previousManifest.toString('ascii'));
    assert.equal((await planDirectRelease({ url: channelUrl, trust, versionName: '0.2.0', first: true })).versionCode, 1);
    await assert.rejects(planDirectRelease({ url: channelUrl, trust, versionName: '0.2.0', first: true, previousFile }),
      /ambiguous initial release/);
    await writeFile(previousFile, signedManifest({ ...version, signerSha256: 'ee'.repeat(32) }));
    await assert.rejects(planDirectRelease({ url: channelUrl, trust, versionName: '0.2.2', previousFile }), /fields do not match/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('offline two-channel planning uses one version sequence across stable and Beta', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-channel-plan-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const previousFile = join(directory, 'stable.jws');
  const previousBetaFile = join(directory, 'beta.jws');
  const stableHead = signedManifest(version);
  const betaRelease = { ...version, versionName: '0.2.2-beta.2', versionCode: 33, sha256: 'dd'.repeat(32) };
  const betaHead = signedManifest(betaRelease);
  await Promise.all([writeFile(previousFile, stableHead), writeFile(previousBetaFile, betaHead)]);
  const options = { url: channelUrl, betaUrl: betaChannelUrl, trust, previousFile, previousBetaFile };
  const stable = await planDirectRelease({ ...options, versionName: '0.2.2' });
  const beta = await planDirectRelease({ ...options, channel: 'beta', versionName: '0.2.2-beta.3' });
  assert.equal(stable.versionCode, 34);
  assert.equal(beta.versionCode, stable.versionCode);
  assert.equal(stable.channelUrl, channelUrl);
  assert.equal(beta.channelUrl, betaChannelUrl);
  assert.equal(stable.previousManifest, stableHead.toString('ascii'));
  assert.equal(stable.feeds.previousSiblingManifest, betaHead.toString('ascii'));
  assert.equal(beta.previousManifest, betaHead.toString('ascii'));
  assert.equal(beta.feeds.previousSiblingManifest, stableHead.toString('ascii'));
  const firstBeta = await planDirectRelease({ ...options, channel: 'beta', versionName: '0.2.2-beta.3', previousBetaFile: '-' });
  assert.equal(firstBeta.versionCode, 30);
  assert.equal(firstBeta.previousManifest, null);
  assert.equal((await planDirectRelease({ url: channelUrl, betaUrl: betaChannelUrl, trust, first: true, versionName: '1.0.0' })).versionCode, 1);
  await assert.rejects(planDirectRelease({ ...options, previousBetaFile: undefined, versionName: '0.2.2' }), /both previous Android manifests/);
  await assert.rejects(planDirectRelease({ ...options, versionName: '0.2.2-beta.3' }), /stable release channel/);
  await assert.rejects(planDirectRelease({ ...options, channel: 'beta', versionName: '0.2.2-beta.03' }), /beta release channel/);
  await assert.rejects(planDirectRelease({ ...options, betaUrl: channelUrl, versionName: '0.2.2' }), /distinct.*same HTTPS origin/);
  await assert.rejects(planDirectRelease({ ...options, betaUrl: 'https://other.test/android/beta.jws', versionName: '0.2.2' }), /distinct.*same HTTPS origin/);
  await writeFile(previousBetaFile, stableHead);
  await assert.rejects(planDirectRelease({ ...options, versionName: '0.2.2' }), /different channel than beta/);
  await writeFile(previousBetaFile, signedManifest({ ...betaRelease, versionCode: version.versionCode }));
  await assert.rejects(planDirectRelease({ ...options, versionName: '0.2.2' }), /reuse a version code for different APKs/);
});

test('release verification rejects unauthentic, externally directed and noncanonical manifests', () => {
  assert.deepEqual(readSignedRelease(signedManifest(version), trust), version);
  const wrongSigner = generateKeyPairSync('rsa', { modulusLength: 2048 });
  assert.throws(() => readSignedRelease(signedManifest(version, wrongSigner.privateKey), trust), /Cannot authenticate/);
  assert.throws(() => readSignedRelease(signedManifest({ ...version, apkPath: '//evil.test/muster.apk' }), trust), /fields do not match/);
  assert.throws(() => readSignedRelease(Buffer.from(signedManifest(version).toString('ascii').replace(/\n$/, '=\n')), trust),
    /Cannot authenticate/);
});

test('isolated build uses the authenticated plan and ignores stale build-version and channel environment', async () => {
  const plan = await planDirectRelease({ url: channelUrl, trust, versionName: '0.2.0', first: true });
  const env = {
    MUSTER_ANDROID_UPDATE_GITHUB_REPOSITORY: 'another/app',
    MUSTER_ANDROID_UPDATE_URL: 'https://old.test/latest.jws',
    MUSTER_ANDROID_BETA_UPDATE_URL: 'https://old.test/beta.jws',
    MUSTER_ANDROID_VERSION_CODE: '33',
    MUSTER_MOBILE_VERSION_NAME: '2.0.0',
    MUSTER_ANDROID_KEYSTORE: 'release-fixture.p12',
    MUSTER_ANDROID_KEYSTORE_PASSWORD: 'test-password',
    MUSTER_ANDROID_KEY_ALIAS: 'test-alias',
  };
  const buildEnv = directBuildEnvironment(plan, trust, env, true);
  assert.equal(buildEnv.MUSTER_ANDROID_UPDATE_GITHUB_REPOSITORY, '');
  assert.equal(buildEnv.MUSTER_ANDROID_UPDATE_URL, channelUrl);
  assert.equal(buildEnv.MUSTER_ANDROID_BETA_UPDATE_URL, '');
  assert.equal(buildEnv.MUSTER_ANDROID_VERSION_CODE, '1');
  assert.equal(buildEnv.MUSTER_MOBILE_VERSION_NAME, '0.2.0');
  assert.equal(buildEnv.EXPO_NO_DOTENV, '1');
  assert.equal(buildEnv.EXPO_OFFLINE, '1');
  assert.equal(env.MUSTER_ANDROID_VERSION_CODE, '33');
  assert.throws(() => directBuildEnvironment({ ...plan, versionCode: 33 }, trust, env, false), /follow the signed channel/);
  assert.throws(() => directBuildEnvironment(plan, trust, { ...env, MUSTER_ANDROID_KEYSTORE: '' }, false), /keystore/);
  const beta = await planDirectRelease({ url: channelUrl, betaUrl: betaChannelUrl, trust, channel: 'beta', versionName: '0.2.0-beta.1', first: true });
  const betaEnv = directBuildEnvironment(beta, trust, env, false);
  assert.equal(betaEnv.MUSTER_ANDROID_UPDATE_URL, channelUrl);
  assert.equal(betaEnv.MUSTER_ANDROID_BETA_UPDATE_URL, betaChannelUrl);
  await assert.rejects(buildDirectRelease({ plan, trust, sourceCommit: 'HEAD' }), /full Android source commit SHA/);
});

test('isolated build selects the proper Windows, macOS and Linux wrappers and preserves path arguments', () => {
  const android = join(tmpdir(), 'app source', 'android');
  const npm = join(tmpdir(), 'node distribution', 'npm-cli.js');
  const windows = directBuildCommands(android, undefined, true, 'win32');
  assert.deepEqual(windows.install, ['cmd.exe', '/d', '/c', 'npm.cmd', 'ci', '--no-audit', '--no-fund', '--offline']);
  assert.deepEqual(windows.assemble, ['cmd.exe', '/d', '/c', 'gradlew.bat', ':app:assembleRelease', '--no-daemon', '--offline']);
  for (const platform of ['darwin', 'linux']) {
    const commands = directBuildCommands(android, npm, false, platform);
    assert.deepEqual(commands.prebuild, [process.execPath, npm, 'run', 'prebuild', '--', '--platform', 'android']);
    assert.deepEqual(commands.assemble, [join(android, 'gradlew'), ':app:assembleRelease', '--no-daemon']);
  }
});

test('the checksum supplied by the approver gates local and deployed verification', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-release-approval-'));
  const approvalFile = join(directory, 'approval.json');
  try {
    await writeFile(approvalFile, '{"format":1}\n');
    for (const phase of ['local', 'asset', 'live']) {
      await assert.rejects(verifyDirectRelease({ approvalFile, approvalDigest: '00'.repeat(32), trust, phase }),
        /differs from the reviewed record/);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const execFileAsync = promisify(execFile);

function elfLibrary(abi, { alignment = 16_384n, address = 16_384n, fileSize = 120n, segmentType = 1 } = {}) {
  const elf = Buffer.alloc(120);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(elf); // ELF64, little-endian, version 1
  elf.writeUInt16LE(3, 16); // ET_DYN
  elf.writeUInt16LE(abi === 'arm64-v8a' ? 183 : 62, 18);
  elf.writeUInt32LE(1, 20);
  elf.writeBigUInt64LE(64n, 32);
  elf.writeUInt16LE(64, 52);
  elf.writeUInt16LE(56, 54);
  elf.writeUInt16LE(1, 56);
  elf.writeUInt32LE(segmentType, 64);
  elf.writeBigUInt64LE(address, 80);
  elf.writeBigUInt64LE(fileSize, 96);
  elf.writeBigUInt64LE(fileSize, 104);
  elf.writeBigUInt64LE(alignment, 112);
  return elf;
}

test('APK ELF inspection validates load segments on both 64-bit ABIs', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'muster-android-elf-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const jdkTool = name => {
    const binary = process.platform === 'win32' ? name + '.exe' : name;
    return process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', binary) : binary;
  };
  const apk = join(temporary, 'fixture with spaces.apk');
  const entries = join(temporary, 'entries');
  const arm64 = 'arm64-v8a';
  const x64 = 'x86_64';
  const armLibrary = join(entries, 'lib', arm64, 'libfixture.so');
  const x64Library = join(entries, 'lib', x64, 'libfixture.so');
  const arm32Library = join(entries, 'lib', 'armeabi-v7a', 'libfixture.so');
  await Promise.all([arm64, x64, 'armeabi-v7a'].map(abi => mkdir(join(entries, 'lib', abi), { recursive: true })));
  await writeFile(arm32Library, Buffer.alloc(1));
  const inspect = async (arm, intel) => {
    await Promise.all([writeFile(armLibrary, arm), writeFile(x64Library, intel)]);
    await execFileAsync(jdkTool('jar'), ['--create', '--no-manifest', '--file', apk, '-C', entries, '.']);
    return verifyApkElfAlignment(apk, jdkTool('java'));
  };
  const goodArm = elfLibrary(arm64);
  const goodIntel = elfLibrary(x64, { alignment: 65_536n, address: 65_536n });
  assert.equal(await inspect(goodArm, goodIntel), 2);
  const invalid = [
    ['arm64 4 KiB segment', elfLibrary(arm64, { alignment: 4096n }), goodIntel, /arm64-v8a.*16 KiB/],
    ['x64 incongruent segment', goodArm, elfLibrary(x64, { address: 4096n }), /x86_64.*16 KiB/],
    ['non-power-of-two p_align', elfLibrary(arm64, { alignment: 24_576n }), goodIntel, /arm64-v8a.*16 KiB/],
    ['wrong ABI', goodArm, goodArm, /x86_64.*shared library for this ABI/],
    ['truncated program header', goodArm.subarray(0, -1), goodIntel, /arm64-v8a.*truncated.*header table/],
    ['segment outside entry', goodArm, elfLibrary(x64, { fileSize: 121n }), /x86_64.*truncated file range/],
    ['no load segment', elfLibrary(arm64, { segmentType: 2 }), goodIntel, /arm64-v8a.*no PT_LOAD/],
  ];
  for (const [label, arm, intel, error] of invalid) {
    await t.test(label, () => assert.rejects(inspect(arm, intel), error));
  }
});

async function originCandidate(origin, directory, versionCode,
  { previousManifest = null, fill = versionCode, url = channelUrl, sizeBytes = 4_096, certificate, feeds, versionName = version.versionName } = {}) {
  await mkdir(directory);
  const bytes = Buffer.alloc(sizeBytes, fill);
  const apkPath = `/android/muster-${versionCode}-${digest(bytes)}.apk`;
  const release = { ...version, apkPath, sha256: digest(bytes), sizeBytes, versionCode, versionName };
  const manifest = signedManifest(release);
  const plan = { format: 1, signerSha256: fingerprint, channelUrl: url, versionName: release.versionName, versionCode, previousManifest,
    ...(feeds ? { feeds } : {}) };
  const approval = Buffer.from(JSON.stringify({ format: 1, plan, manifestSha256: digest(manifest) }));
  const approvalFile = join(directory, 'approval.json');
  const source = join(directory, 'source.apk');
  await Promise.all([
    writeFile(approvalFile, approval), writeFile(join(directory, 'latest.jws'), manifest), writeFile(source, bytes),
  ]);
  const stage = () => stageAndroidOriginAsset({ origin, pathname: apkPath, source, verify: async file => {
    const stored = await readFile(file);
    if (digest(stored) !== release.sha256) throw new Error('APK digest mismatch');
  } });
  const candidate = { approvalFile, approvalDigest: digest(approval), origin };
  const activateFromChild = umask => execFileAsync(process.execPath, ['--input-type=module', '-e', `
    import { createPublicKey } from 'node:crypto';
    import { activateDirectRelease } from ${JSON.stringify(new URL('./android-direct-release.mjs', import.meta.url).href)};
    const { publicKey, fingerprint, umask, ...candidate } = JSON.parse(process.argv[1]);
    if (umask !== undefined) process.umask(umask);
    try { console.log(JSON.stringify(await activateDirectRelease({ ...candidate, trust: { key: createPublicKey(publicKey), fingerprint } }))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `, JSON.stringify({ ...candidate, fingerprint, umask, publicKey: trust.key.export({ format: 'pem', type: 'spki' }) })],
  certificate && { env: { ...process.env, NODE_EXTRA_CA_CERTS: certificate } }).then(({ stdout }) => JSON.parse(stdout));
  const activate = () => certificate ? activateFromChild() : activateDirectRelease({ ...candidate, trust });
  return { stage, activate, activateFromChild, bytes, manifest, source, apkPath, approvalFile, approvalDigest: candidate.approvalDigest };
}

async function verifyOverHttps(candidate, certificate, phase) {
  const { approvalFile, approvalDigest } = candidate;
  const options = { approvalFile, approvalDigest, fingerprint, phase, publicKey: trust.key.export({ format: 'pem', type: 'spki' }) };
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', `
    import { createPublicKey } from 'node:crypto';
    import { verifyDirectRelease } from ${JSON.stringify(new URL('./android-direct-release.mjs', import.meta.url).href)};
    const { publicKey, fingerprint, ...candidate } = JSON.parse(process.argv[1]);
    try { console.log(JSON.stringify(await verifyDirectRelease({ ...candidate, trust: { key: createPublicKey(publicKey), fingerprint } }))); }
    catch (error) { console.error(error.message); process.exitCode = 1; }
  `, JSON.stringify(options)], { env: { ...process.env, NODE_EXTRA_CA_CERTS: certificate } });
  return JSON.parse(stdout);
}

async function releaseAtHttpsEdge(t, { sizeBytes } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-edge-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const edge = await androidReleaseHttpsFixture(directory, t);
  const origin = join(directory, 'origin');
  const connection = { url: edge.url, certificate: edge.certificate };
  const previous = await originCandidate(origin, join(directory, 'previous'), 1, connection);
  const current = await originCandidate(origin, join(directory, 'current'), 2, {
    ...connection, sizeBytes, previousManifest: previous.manifest.toString('ascii'),
  });
  const manifestPath = new URL(edge.url).pathname;
  return { ...edge, origin, previous, current, manifestPath,
    verify: phase => verifyOverHttps(current, edge.certificate, phase) };
}

test('online two-channel planning reads each signed head and tolerates an unpublished sibling', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-channel-edge-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const edge = await androidReleaseHttpsFixture(directory, t);
  const betaUrl = new URL('beta.jws', edge.url);
  const options = { url: edge.url, betaUrl: betaUrl.href, versionName: '0.3.0-beta.1', channel: 'beta',
    fingerprint, publicKey: trust.key.export({ format: 'pem', type: 'spki' }) };
  const plan = async () => {
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', `
      import { createPublicKey } from 'node:crypto';
      import { planDirectRelease } from ${JSON.stringify(new URL('./android-direct-release.mjs', import.meta.url).href)};
      const { publicKey, fingerprint, ...options } = JSON.parse(process.argv[1]);
      console.log(JSON.stringify(await planDirectRelease({ ...options, trust: { key: createPublicKey(publicKey), fingerprint } })));
    `, JSON.stringify(options)], { env: { ...process.env, NODE_EXTRA_CA_CERTS: edge.certificate } });
    return JSON.parse(stdout);
  };
  await assert.rejects(plan(), /Both Android feeds are empty/);
  const stableHead = signedManifest(version);
  edge.ordinary.set(new URL(edge.url).pathname, stableHead);
  const firstBeta = await plan();
  assert.equal(firstBeta.versionCode, version.versionCode + 1);
  assert.equal(firstBeta.previousManifest, null);
  assert.equal(firstBeta.feeds.previousSiblingManifest, stableHead.toString('ascii'));
  edge.ordinary.set(betaUrl.pathname, signedManifest({ ...version, versionName: '0.2.2-beta.1', versionCode: 33 }));
  assert.equal((await plan()).versionCode, 34);
});

test('stable and Beta cannot activate separate APKs with the same version code, even after a missing head', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-dual-activation-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const edge = await androidReleaseHttpsFixture(directory, t);
  const origin = join(directory, 'origin');
  const stableUrl = new URL(edge.url);
  const betaUrl = new URL('beta.jws', stableUrl);
  const channels = { certificate: edge.certificate, feeds: { stableUrl: stableUrl.href, betaUrl: betaUrl.href, previousSiblingManifest: null } };
  const stable = await originCandidate(origin, join(directory, 'stable'), 1, { ...channels, url: stableUrl.href });
  const beta = await originCandidate(origin, join(directory, 'beta'), 1,
    { ...channels, url: betaUrl.href, fill: 2, versionName: '0.3.0-beta.1' });
  for (const candidate of [stable, beta]) edge.ordinary.set(candidate.apkPath, candidate.bytes);
  await Promise.all([stable.stage(), beta.stage()]);
  const outcomes = await Promise.allSettled([stable.activate(), beta.activate()]);
  const winner = outcomes.findIndex(outcome => outcome.status === 'fulfilled');
  assert.notEqual(winner, -1);
  assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
  assert.match(outcomes[1 - winner].reason.stderr, /sibling Android channel has changed/);
  const candidates = [stable, beta];
  const winnerPath = join(origin, [stableUrl, betaUrl][winner].pathname.slice(1));
  assert.deepEqual(await readFile(winnerPath), candidates[winner].manifest);
  await rm(winnerPath);
  await assert.rejects(candidates[1 - winner].activate(), /sibling Android channel already reserved/);
  await candidates[winner].activate();
  assert.deepEqual(await readFile(winnerPath), candidates[winner].manifest);
});

test('asset and live report verified resume from a bounded identity If-Range request', async t => {
  const sizeBytes = 150 * 1024 + 17;
  const edge = await releaseAtHttpsEdge(t, { sizeBytes });
  const etag = '"immutable-apk"';
  edge.ordinary.set(edge.current.apkPath, edge.current.bytes);
  edge.ordinary.set(edge.manifestPath, edge.previous.manifest);
  edge.rangeOptions.set(edge.current.apkPath, { etag });
  assert.equal((await edge.verify('asset')).resumeVerified, true);
  edge.ordinary.set(edge.manifestPath, edge.current.manifest);
  assert.equal((await edge.verify('live')).resumeVerified, true);
  const probe = { range: `bytes=${sizeBytes - 64 * 1024}-`, ifRange: etag, encoding: 'identity' };
  assert.deepEqual(edge.rangeRequests, [probe, probe]);
});

test('activation validates the public APK before moving the channel', async t => {
  const edge = await releaseAtHttpsEdge(t);
  const publicManifest = join(edge.origin, 'android', 'latest.jws');
  const reservation = join(edge.origin, 'android', `.muster-version-${digest(edge.manifestPath)}.jws`);
  const unavailable = /APK verification failed on a normal HTTPS request.*HTTP 404/;
  const assertActivationFailure = (candidate, reason) =>
    assert.rejects(candidate.activate(), error => reason.test(error.stderr));

  await edge.previous.stage();
  await assertActivationFailure(edge.previous, unavailable);
  await assert.rejects(readFile(publicManifest), { code: 'ENOENT' });
  await assert.rejects(readFile(reservation), { code: 'ENOENT' });

  edge.ordinary.set(edge.previous.apkPath, edge.previous.bytes);
  await edge.previous.activate();
  const unchanged = async () => {
    assert.deepEqual(await readFile(publicManifest), edge.previous.manifest);
    assert.deepEqual(await readFile(reservation), edge.previous.manifest);
  };
  await unchanged();

  await edge.current.stage();
  await assertActivationFailure(edge.current, unavailable);
  await unchanged();

  edge.ordinary.set(edge.current.apkPath, Buffer.alloc(edge.current.bytes.length, 23));
  edge.revalidated.set(edge.current.apkPath, edge.current.bytes);
  await assertActivationFailure(edge.current, /APK verification failed on a normal HTTPS request.*SHA-256/);
  await unchanged();

  const etag = '"fixture-signed-release"';
  edge.ordinary.set(edge.current.apkPath, edge.current.bytes);
  edge.rangeOptions.set(edge.current.apkPath, { etag, mode: 'ignore' });
  await edge.current.activate();
  assert.deepEqual(await readFile(publicManifest), edge.current.manifest);
  assert.deepEqual(await readFile(reservation), edge.current.manifest);
  assert.deepEqual(edge.rangeRequests, [{ range: 'bytes=1-', ifRange: etag, encoding: 'identity' }]);
  edge.rangeOptions.delete(edge.current.apkPath);
  await edge.current.activate();
  await rm(publicManifest);
  await edge.current.activate();
  assert.deepEqual(await readFile(publicManifest), edge.current.manifest);
  assert.deepEqual(await readFile(reservation), edge.current.manifest);
});

test('valid complete APKs remain verifiable when the range is ignored, lies, or has no strong ETag', async t => {
  const edge = await releaseAtHttpsEdge(t);
  edge.ordinary.set(edge.current.apkPath, edge.current.bytes);
  edge.ordinary.set(edge.manifestPath, edge.previous.manifest);
  const etag = '"immutable-apk"';

  const unsuitable = ['ignore', 'wrong-slice', 'wrong-total', 'wrong-etag', 'unavailable'];
  for (const mode of unsuitable) {
    edge.rangeOptions.set(edge.current.apkPath, { etag, mode });
    const result = await edge.verify('asset');
    assert.equal(result.versionCode, 2);
    assert.equal(result.resumeVerified, false, mode);
  }
  assert.deepEqual(edge.rangeRequests, Array(unsuitable.length).fill({ range: 'bytes=1-', ifRange: etag, encoding: 'identity' }));
  edge.rangeOptions.set(edge.current.apkPath, { etag: `W/${etag}` });
  assert.equal((await edge.verify('asset')).resumeVerified, false);
  edge.rangeOptions.delete(edge.current.apkPath);
  assert.equal((await edge.verify('asset')).resumeVerified, false);
  assert.equal(edge.rangeRequests.length, unsuitable.length);
});

test('live verification rejects an old signed manifest still served to ordinary requests', async t => {
  const edge = await releaseAtHttpsEdge(t);
  edge.ordinary.set(edge.current.apkPath, edge.current.bytes);
  edge.ordinary.set(edge.manifestPath, edge.previous.manifest);
  edge.revalidated.set(edge.manifestPath, edge.current.manifest);
  await assert.rejects(edge.verify('live'), /normal HTTPS request.*CDN cache/i);

  edge.ordinary.set(edge.manifestPath, edge.current.manifest);
  assert.equal((await edge.verify('live')).versionCode, 2);
});

test('asset and live verification hash the complete APK returned to ordinary clients', async t => {
  const edge = await releaseAtHttpsEdge(t);
  edge.ordinary.set(edge.manifestPath, edge.previous.manifest);
  edge.ordinary.set(edge.current.apkPath, Buffer.alloc(edge.current.bytes.length, 9));
  edge.revalidated.set(edge.current.apkPath, edge.current.bytes);
  await assert.rejects(edge.verify('asset'), /normal HTTPS request.*SHA-256/i);

  edge.ordinary.set(edge.current.apkPath, edge.current.bytes);
  assert.equal((await edge.verify('asset')).versionCode, 2);
  edge.revalidated.set(edge.manifestPath, edge.current.manifest);
  await assert.rejects(edge.verify('asset'), /current channel has changed/i);

  edge.ordinary.set(edge.manifestPath, edge.current.manifest);
  edge.ordinary.set(edge.current.apkPath, Buffer.alloc(edge.current.bytes.length, 9));
  await assert.rejects(edge.verify('live'), /normal HTTPS request.*SHA-256/i);
});

test('asset and live reject range metadata on an ordinary complete APK response', async t => {
  const edge = await releaseAtHttpsEdge(t);
  const { apkPath, bytes } = edge.current;
  edge.ordinary.set(apkPath, bytes);
  edge.revalidated.set(apkPath, bytes);
  const invalid = [
    ['content-range', { 'Content-Range': `bytes 0-${bytes.length - 1}/${bytes.length}` }, /Content-Range/],
    ['empty content-range', { 'Content-Range': '' }, /Content-Range/],
    ['multipart content-type', { 'Content-Type': 'MuLtiPart/ByteRanges ; boundary=fixture' }, /multipart\/byteranges/],
    ['second multipart content-type', {
      'Content-Type': ['application/vnd.android.package-archive', 'multipart/byteranges; boundary=fixture'],
    }, /multipart\/byteranges/],
  ];
  for (const phase of ['asset', 'live']) {
    edge.ordinary.set(edge.manifestPath, phase === 'asset' ? edge.previous.manifest : edge.current.manifest);
    for (const [label, headers, error] of invalid) {
      await t.test(`${phase} rejects ${label}`, async () => {
        edge.ordinaryHeaders.set(apkPath, headers);
        await assert.rejects(edge.verify(phase), failure =>
          /normal HTTPS request.*CDN cache/i.test(failure.stderr) && error.test(failure.stderr));
      });
    }
    edge.ordinaryHeaders.set(apkPath, { 'Content-Type': 'application/vnd.android.package-archive' });
    assert.equal((await edge.verify(phase)).resumeVerified, false);
  }
});

test('staging only exposes complete immutable bytes and does not activate the channel', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-stage-'));
  const origin = join(directory, 'origin');
  const channel = join(origin, 'android', 'latest.jws');
  try {
    const candidate = await originCandidate(origin, join(directory, 'candidate'), 1);
    await assert.rejects(candidate.activate(), { code: 'ENOENT' });
    const [apk, repeated] = await Promise.all([candidate.stage(), candidate.stage()]);
    assert.equal(apk, repeated);
    assert.deepEqual(await readFile(apk), candidate.bytes);
    await assert.rejects(readFile(channel), { code: 'ENOENT' });

    await writeFile(apk, Buffer.alloc(candidate.bytes.length, 23));
    await assert.rejects(candidate.stage(), /APK digest mismatch/);
    await assert.rejects(candidate.activate(), /length or SHA-256/);
    assert.deepEqual(await readFile(apk), Buffer.alloc(candidate.bytes.length, 23));
    await assert.rejects(readFile(channel), { code: 'ENOENT' });
    assert.deepEqual(await readdir(join(origin, 'android')), [candidate.apkPath.split('/').at(-1)]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('staging and activation allow traversal of new origin directories under a restrictive umask',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'muster-android-origin-directories-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const edge = await androidReleaseHttpsFixture(directory, t);
    const origin = join(directory, 'origin');
    const existing = join(origin, 'updates');
    await mkdir(existing, { recursive: true });
    await chmod(origin, 0o750);
    await chmod(existing, 0o710);
    const candidate = await originCandidate(origin, join(directory, 'candidate'), 1, {
      url: new URL('/updates/beta/latest.jws', edge.url).href, certificate: edge.certificate,
    });

    const payload = { origin, pathname: candidate.apkPath, source: candidate.source, sha256: digest(candidate.bytes) };
    await execFileAsync(process.execPath, ['--input-type=module', '-e', `
      import { createHash } from 'node:crypto';
      import { readFile } from 'node:fs/promises';
      import { stageAndroidOriginAsset } from ${JSON.stringify(new URL('./android-release-origin.mjs', import.meta.url).href)};
      const { sha256, ...payload } = JSON.parse(process.argv[1]);
      process.umask(0o077);
      await stageAndroidOriginAsset({ ...payload, verify: async file => {
        if (createHash('sha256').update(await readFile(file)).digest('hex') !== sha256) throw new Error('APK digest mismatch');
      } });
    `, JSON.stringify(payload)]);
    edge.ordinary.set(candidate.apkPath, candidate.bytes);
    await candidate.activateFromChild(0o077);

    const mode = async path => (await stat(path)).mode & 0o777;
    assert.equal(await mode(join(origin, 'android')), 0o755);
    assert.equal(await mode(join(existing, 'beta')), 0o755);
    assert.equal(await mode(origin), 0o750);
    assert.equal(await mode(existing), 0o710);
  });

test('activation publishes a readable manifest and private reservation despite a restrictive umask',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'muster-android-umask-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const edge = await androidReleaseHttpsFixture(directory, t);
    const connection = { url: edge.url, certificate: edge.certificate };
    const origin = join(directory, 'origin');
    const channel = join(origin, 'android');
    const manifestPath = join(channel, 'latest.jws');
    const first = await originCandidate(origin, join(directory, 'first'), 1, connection);
    await first.stage();
    edge.ordinary.set(first.apkPath, first.bytes);
    await first.activateFromChild(0o022);
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o644);

    const second = await originCandidate(origin, join(directory, 'second'), 2, {
      ...connection, previousManifest: first.manifest.toString('ascii'),
    });
    await second.stage();
    edge.ordinary.set(second.apkPath, second.bytes);
    await second.activateFromChild(0o077);
    assert.deepEqual(await readFile(manifestPath), second.manifest);
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o644);

    const reservation = (await readdir(channel)).find(name => name.startsWith('.muster-version-'));
    assert.ok(reservation);
    assert.equal((await stat(join(channel, reservation))).mode & 0o777, 0o600);
  });

test('retrying the same release repairs unreadable public bits without following a manifest symlink',
  { skip: process.platform === 'win32' }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'muster-android-umask-retry-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const edge = await androidReleaseHttpsFixture(directory, t);
    const origin = join(directory, 'origin');
    const candidate = await originCandidate(origin, join(directory, 'candidate'), 1, { url: edge.url, certificate: edge.certificate });
    await candidate.stage();
    edge.ordinary.set(candidate.apkPath, candidate.bytes);
    const { manifestPath } = await candidate.activate();
    await chmod(manifestPath, 0o600);
    await candidate.activateFromChild(0o077);
    assert.deepEqual(await readFile(manifestPath), candidate.manifest);
    assert.equal((await stat(manifestPath)).mode & 0o777, 0o644);

    const linkTarget = join(directory, 'private.jws');
    await writeFile(linkTarget, candidate.manifest);
    await chmod(linkTarget, 0o600);
    await rm(manifestPath);
    await symlink(linkTarget, manifestPath);
    await assert.rejects(candidate.activate(), /must be a bounded regular file/);
    assert.equal((await stat(linkTarget)).mode & 0o777, 0o600);
  });

test('activation atomically admits one reviewed successor and a retry cannot move the channel backwards', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-activate-'));
  const edge = await androidReleaseHttpsFixture(directory, t);
  const connection = { url: edge.url, certificate: edge.certificate };
  const origin = join(directory, 'origin');
  try {
    const first = await originCandidate(origin, join(directory, 'first'), 1, connection);
    await first.stage();
    edge.ordinary.set(first.apkPath, first.bytes);
    const { manifestPath } = await first.activate();
    assert.deepEqual(await readFile(manifestPath), first.manifest);
    assert.equal((await first.activate()).manifestPath, manifestPath);

    const candidates = await Promise.all([2, 3].map(fill => originCandidate(origin, join(directory, `next-${fill}`),
      2, { ...connection, previousManifest: first.manifest.toString('ascii'), fill })));
    await Promise.all(candidates.map(candidate => candidate.stage()));
    for (const candidate of candidates) edge.ordinary.set(candidate.apkPath, candidate.bytes);
    const { DatabaseSync } = await import('node:sqlite');
    const lock = new DatabaseSync(join(origin, '.muster-activation.sqlite'));
    lock.exec('BEGIN IMMEDIATE');
    const children = Promise.allSettled(candidates.map(candidate => candidate.activateFromChild()));
    try {
      const deadline = Date.now() + 3_000;
      let waiting = 0;
      while (Date.now() < deadline) {
        const entries = await readdir(join(origin, 'android'));
        waiting = entries.filter(name => name.startsWith('.muster-activation-')).length;
        if (waiting === candidates.length) break;
        await delay(20);
      }
      assert.equal(waiting, candidates.length);
      assert.equal(await Promise.race([children, delay(100, 'waiting on lock')]), 'waiting on lock');
      assert.deepEqual(await readFile(manifestPath), first.manifest);
    } finally {
      lock.close();
      await children;
    }
    const outcomes = await children;
    const winner = outcomes.findIndex(outcome => outcome.status === 'fulfilled');
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
    assert.match(outcomes[1 - winner].reason.stderr, /current channel has changed/);
    assert.deepEqual(await readFile(manifestPath), candidates[winner].manifest);
    await assert.rejects(first.activate(), /current channel has changed/);
    assert.deepEqual(await readFile(manifestPath), candidates[winner].manifest);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('restoring an old public manifest cannot reassign a version that phones have already seen', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-restore-'));
  const edge = await androidReleaseHttpsFixture(directory, t);
  const connection = { url: edge.url, certificate: edge.certificate };
  const origin = join(directory, 'origin');
  try {
    const first = await originCandidate(origin, join(directory, 'first'), 1, connection);
    await first.stage();
    edge.ordinary.set(first.apkPath, first.bytes);
    const { manifestPath } = await first.activate();
    const previous = first.manifest.toString('ascii');
    const second = await originCandidate(origin, join(directory, 'second'), 2, { ...connection, previousManifest: previous });
    await second.stage();
    edge.ordinary.set(second.apkPath, second.bytes);
    await second.activate();

    await writeFile(manifestPath, first.manifest);
    const replacement = await originCandidate(origin, join(directory, 'replacement'), 2, { ...connection, previousManifest: previous, fill: 10 });
    await replacement.stage();
    edge.ordinary.set(replacement.apkPath, replacement.bytes);
    await assert.rejects(replacement.activate(), /version code has already been reserved/i);
    await assert.rejects(first.activate(), /version code has already been reserved/i);
    assert.deepEqual(await readFile(manifestPath), first.manifest);

    await second.activate();
    assert.deepEqual(await readFile(manifestPath), second.manifest);
    await rm(manifestPath);
    await assert.rejects(first.activate(), /version code has already been reserved/i);
    await second.activate();
    assert.deepEqual(await readFile(manifestPath), second.manifest);

    const third = await originCandidate(origin, join(directory, 'third'), 3, {
      ...connection, previousManifest: second.manifest.toString('ascii'),
    });
    await third.stage();
    edge.ordinary.set(third.apkPath, third.bytes);
    await third.activate();
    assert.deepEqual(await readFile(manifestPath), third.manifest);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('staging rejects non-portable paths and symlinked server directories', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'muster-android-path-'));
  const origin = join(directory, 'origin');
  try {
    const candidate = await originCandidate(origin, join(directory, 'candidate'), 1);
    const verify = () => { throw new Error('must reject before reading the APK'); };
    for (const pathname of ['/android/../one.apk', '/android/%2E%2E/one.apk', '/android/NUL.apk']) {
      await assert.rejects(stageAndroidOriginAsset({ origin, pathname, source: candidate.source, verify }), /portable file path/);
    }
    if (process.platform !== 'win32') {
      await mkdir(origin);
      await symlink(directory, join(origin, 'android'), 'dir');
      await assert.rejects(candidate.stage(), /real directories/);
      await assert.rejects(candidate.activate(), /real directories/);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
