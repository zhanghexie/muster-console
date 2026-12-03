import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageName = 'com.muster.mobile';
const maxVersionCode = 2_100_000_000;
const maxApkBytes = 500 * 1024 * 1024;
export const manifestHeader = Buffer.from('{"alg":"RS256","typ":"MUSTER-ANDROID-UPDATE"}').toString('base64url');
const signerSource = fileURLToPath(new URL('./SignAndroidUpdateManifest.java', import.meta.url));
const optionNames = new Set(['apk', 'apk-path', 'previous-version-code', 'output']);

export function parseReleaseOptions(args) {
  const values = new Map();
  for (let i = 0; i < args.length; i += 2) {
    const option = args[i].startsWith('--') ? args[i].slice(2) : '';
    const value = args[i + 1];
    if (!optionNames.has(option) || values.has(option) || !value || value.startsWith('--')) {
      throw new Error('Expected --apk, --apk-path, --previous-version-code and --output exactly once.');
    }
    values.set(option, value);
  }
  if (values.size !== optionNames.size) throw new Error('Expected --apk, --apk-path, --previous-version-code and --output.');
  const previous = values.get('previous-version-code');
  const previousVersionCode = Number(previous);
  if (!/^(0|[1-9]\d{0,9})$/.test(previous) || previousVersionCode >= maxVersionCode) {
    throw new Error('Invalid previous Android version code. Use 0 for the first direct release.');
  }
  const apkPath = values.get('apk-path');
  if (!/^\/[A-Za-z0-9_./-]{1,240}\.apk$/.test(apkPath) || apkPath.slice(1).split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Expected an APK path on the same HTTPS origin as the release manifest.');
  }
  return { apk: values.get('apk'), apkPath, previousVersionCode, output: values.get('output') };
}

export function readVerifiedApkInfo(badging, verification, previousVersionCode) {
  const match = /^package: name='([^']+)' versionCode='([1-9]\d{0,9})' versionName='([^']+)'/m.exec(badging);
  const versionCode = Number(match?.[2]);
  const versionName = match?.[3];
  if (!match || match[1] !== packageName || versionCode <= previousVersionCode || versionCode > maxVersionCode ||
      versionName.length > 64 || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9][A-Za-z0-9.-]{0,31})?$/.test(versionName)) {
    throw new Error('APK must be Muster with a valid version name and an increased Android version code.');
  }
  const fingerprints = [...verification.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]{64})\s*$/gm)];
  if (!/^Verifies\s*$/m.test(verification) || !/^Number of signers: 1\s*$/m.test(verification) || fingerprints.length !== 1 ||
      !/^Verified using v2 scheme \(APK Signature Scheme v2\): true\s*$/m.test(verification) ||
      /^Signer #\d+ certificate DN: (?:.*,\s*)?CN=Android Debug(?:,|\s*$)/im.test(verification)) {
    throw new Error('APK must have one permanent non-debug APK signing certificate and a verified v2 signature.');
  }
  return { versionCode, versionName, signerSha256: fingerprints[0][1] };
}

function execute(binary, args, description, input) {
  const result = spawnSync(binary, args, { encoding: 'utf8', input, timeout: 120_000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(description);
  return result.stdout;
}

export async function buildAndroidReleaseManifest(options) {
  const { apk, apkPath, previousVersionCode, output } = options;
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const buildTools = process.env.MUSTER_ANDROID_BUILD_TOOLS || (sdk && join(sdk, 'build-tools', '36.0.0'));
  const javaBase = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java') : 'java';
  const executableSuffix = process.platform === 'win32' ? '.exe' : '';
  if (!buildTools) throw new Error('Configure the Android SDK or MUSTER_ANDROID_BUILD_TOOLS.');
  const signedFile = resolve(apk);
  const apkBefore = statSync(signedFile);
  if (!apkBefore.isFile() || apkBefore.size < 1024 || apkBefore.size > maxApkBytes) throw new Error('APK size is outside updater limits.');
  if (existsSync(output)) throw new Error('The signed manifest output already exists.');
  const aapt = join(buildTools, 'aapt' + executableSuffix);
  const apksigner = join(buildTools, 'lib', 'apksigner.jar');
  const java = javaBase + executableSuffix;
  const badging = execute(aapt, ['dump', 'badging', signedFile], 'Unable to read the APK manifest.');
  const verification = execute(java, ['-jar', apksigner, 'verify', '--min-sdk-version', '24', '--verbose', '--print-certs', signedFile],
    'Android APK signature verification failed.');
  const release = readVerifiedApkInfo(badging, verification, previousVersionCode);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(signedFile)) hash.update(chunk);
  const apkAfter = statSync(signedFile);
  if (apkBefore.ino !== apkAfter.ino || apkBefore.size !== apkAfter.size || apkBefore.mtimeMs !== apkAfter.mtimeMs) {
    throw new Error('APK changed during verification. Rebuild the signed manifest from the final APK.');
  }
  const payload = { format: 1, packageName, ...release, apkPath, sizeBytes: apkAfter.size, sha256: hash.digest('hex') };
  const body = `${manifestHeader}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  const signature = execute(java, [signerSource, release.signerSha256],
    'Manifest signing failed. Verify the permanent Android keystore matches the APK signer.', body).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(signature)) throw new Error('Invalid response from the manifest signer.');
  writeFileSync(output, `${body}.${signature}\n`, { flag: 'wx' });
  return payload;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const options = parseReleaseOptions(process.argv.slice(2));
    const release = await buildAndroidReleaseManifest(options);
    console.log(`Verified Android ${release.versionName} (${release.versionCode}), ${release.sizeBytes} bytes, SHA-256 ${release.sha256}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Android release verification failed.');
    process.exitCode = 1;
  }
}
