import assert from 'node:assert/strict';
import test from 'node:test';
import { manifestHeader, parseReleaseOptions, readVerifiedApkInfo } from './android-release.mjs';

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
