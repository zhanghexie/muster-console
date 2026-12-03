import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildDirectRelease, directBuildCommands, directBuildEnvironment, planDirectRelease, readSignedRelease, verifyDirectRelease } from './android-direct-release.mjs';
import { manifestHeader, parseReleaseOptions, readApkUpdateChannel, readVerifiedApkInfo, verifyApkRuntime } from './android-release.mjs';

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
    MUSTER_ANDROID_UPDATE_URL: 'https://old.test/latest.jws',
    MUSTER_ANDROID_VERSION_CODE: '33',
    MUSTER_MOBILE_VERSION_NAME: '2.0.0',
    MUSTER_ANDROID_KEYSTORE: 'release-fixture.p12',
    MUSTER_ANDROID_KEYSTORE_PASSWORD: 'test-password',
    MUSTER_ANDROID_KEY_ALIAS: 'test-alias',
  };
  const buildEnv = directBuildEnvironment(plan, trust, env, true);
  assert.equal(buildEnv.MUSTER_ANDROID_UPDATE_URL, channelUrl);
  assert.equal(buildEnv.MUSTER_ANDROID_VERSION_CODE, '1');
  assert.equal(buildEnv.MUSTER_MOBILE_VERSION_NAME, '0.2.0');
  assert.equal(buildEnv.EXPO_NO_DOTENV, '1');
  assert.equal(buildEnv.EXPO_OFFLINE, '1');
  assert.equal(env.MUSTER_ANDROID_VERSION_CODE, '33');
  assert.throws(() => directBuildEnvironment({ ...plan, versionCode: 33 }, trust, env, false), /follow the signed channel/);
  assert.throws(() => directBuildEnvironment(plan, trust, { ...env, MUSTER_ANDROID_KEYSTORE: '' }, false), /keystore/);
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
