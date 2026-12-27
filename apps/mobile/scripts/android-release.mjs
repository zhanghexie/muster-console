import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const packageName = 'com.muster.mobile';
export const maxVersionCode = 2_100_000_000;
export const minApkBytes = 1024;
export const maxApkBytes = 500 * 1024 * 1024;
export const manifestHeader = Buffer.from('{"alg":"RS256","typ":"MUSTER-ANDROID-UPDATE"}').toString('base64url');
const signerSource = fileURLToPath(new URL('./SignAndroidUpdateManifest.java', import.meta.url));
const elfVerifierSource = fileURLToPath(new URL('./VerifyAndroidElfAlignment.java', import.meta.url));
const optionNames = new Set(['apk', 'apk-path', 'previous-version-code', 'output']);
const directArmAndIntelAbi = ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'];
const requiredNativeLibraries = ['libhermesvm.so', 'libreactnative.so', 'libjingle_peerconnection_so.so'];
const updateReceiver = 'expo.modules.musterandroidupdater.UpdateInstallReceiver';
const stableUpdateMetadata = 'expo.modules.musterandroidupdater.RELEASE_URL';
const githubUpdateMetadata = 'expo.modules.musterandroidupdater.GITHUB_REPOSITORY';
const betaUpdateMetadata = 'expo.modules.musterandroidupdater.BETA_RELEASE_URL';

export function validReleaseName(name) {
  return typeof name === 'string' && name.length <= 64 && /^\d+\.\d+\.\d+(?:-[A-Za-z0-9][A-Za-z0-9.-]{0,31})?$/.test(name);
}

export function validApkPath(path) {
  return typeof path === 'string' && /^\/[A-Za-z0-9_./-]{1,240}\.apk$/.test(path) &&
    path.slice(1).split('/').every(part => part && part !== '.' && part !== '..');
}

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
  if (!validApkPath(apkPath)) {
    throw new Error('Expected an APK path on the same HTTPS origin as the release manifest.');
  }
  return { apk: values.get('apk'), apkPath, previousVersionCode, output: values.get('output') };
}

export function readVerifiedApkInfo(badging, verification, previousVersionCode) {
  const match = /^package: name='([^']+)' versionCode='([1-9]\d{0,9})' versionName='([^']+)'/m.exec(badging);
  const versionCode = Number(match?.[2]);
  const versionName = match?.[3];
  if (!match || match[1] !== packageName || versionCode <= previousVersionCode || versionCode > maxVersionCode ||
      !validReleaseName(versionName)) {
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

function execute(binary, args, description, input, env) {
  const result = spawnSync(binary, args, { encoding: 'utf8', input, env, timeout: 120_000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(description);
  return result.stdout;
}

function androidTools(env = process.env) {
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  const buildTools = env.MUSTER_ANDROID_BUILD_TOOLS || (sdk && join(sdk, 'build-tools', '36.0.0'));
  const javaBase = env.JAVA_HOME ? join(env.JAVA_HOME, 'bin', 'java') : 'java';
  const executableSuffix = process.platform === 'win32' ? '.exe' : '';
  if (!buildTools) throw new Error('Configure the Android SDK or MUSTER_ANDROID_BUILD_TOOLS.');
  return {
    aapt: join(buildTools, 'aapt' + executableSuffix),
    zipalign: join(buildTools, 'zipalign' + executableSuffix),
    apksigner: join(buildTools, 'lib', 'apksigner.jar'),
    java: javaBase + executableSuffix,
  };
}

function applicationElements(tree) {
  const manifest = tree.split(/\r?\n/);
  const application = manifest.findIndex(line => /^\s+E: application\b/.test(line));
  if (application < 0) return [];
  const indent = manifest[application].match(/^\s+/)[0];
  const childStart = indent + '  E: ';
  const elements = [{ name: 'application', attributes: {} }];
  for (let i = application + 1; i < manifest.length; i++) {
    const line = manifest[i];
    if (line.startsWith(indent + 'E: ')) break;
    if (line.startsWith(childStart)) {
      elements.push({ name: line.slice(childStart.length).split(' ', 1)[0], attributes: {} });
      continue;
    }
    const element = elements.at(-1);
    const attributeIndent = element.name === 'application' ? indent + '  ' : indent + '    ';
    const match = line.startsWith(attributeIndent + 'A: android:') &&
      /^A: android:(name|value|exported|enabled|debuggable|testOnly)\([^)]+\)=(?:"([^"]+)"|\(type 0x12\)(0x0|0xffffffff)\b)/.exec(line.slice(attributeIndent.length));
    if (match) element.attributes[match[1]] = match[2] ?? (match[3] !== '0x0');
  }
  return elements;
}

function updateMetadataValues(elements, key) {
  return elements.filter(({ name, attributes }) => name === 'meta-data' && attributes.name === key)
    .map(({ attributes }) => attributes.value);
}

export function readApkUpdateChannel(tree) {
  const channelValues = updateMetadataValues(applicationElements(tree), stableUpdateMetadata);
  return channelValues.length === 1 ? (channelValues[0] ?? null) : null;
}

export function verifyApkUpdateChannels(tree, channelUrl, betaChannelUrl) {
  const elements = applicationElements(tree);
  const [stable, ...duplicateStable] = updateMetadataValues(elements, stableUpdateMetadata);
  const beta = updateMetadataValues(elements, betaUpdateMetadata);
  if (stable !== channelUrl || duplicateStable.length || (channelUrl && updateMetadataValues(elements, githubUpdateMetadata).length) ||
      (betaChannelUrl ? beta.length !== 1 || beta[0] !== betaChannelUrl : beta.length !== 0)) {
    throw new Error('APK must embed the planned direct update URLs.');
  }
}

export function verifyApkGitHubRepository(tree, githubRepository) {
  verifyApkUpdateChannels(tree);
  const repositories = updateMetadataValues(applicationElements(tree), githubUpdateMetadata);
  if (repositories.length !== 1 || repositories[0] !== githubRepository) {
    throw new Error('APK must embed the planned GitHub update repository.');
  }
}

export function verifyApkRuntime(badging, tree, paths) {
  const [application, ...children] = applicationElements(tree);
  if (!application || application.attributes.debuggable || application.attributes.testOnly || /^application-debuggable\b/m.test(badging)) {
    throw new Error('A direct release must be a non-debuggable, non-test APK.');
  }
  const receivers = children.filter(({ name, attributes }) => name === 'receiver' && attributes.name === updateReceiver);
  if (receivers.length !== 1 || receivers[0].attributes.exported !== false || receivers[0].attributes.enabled === false) {
    throw new Error('APK is missing its private Android update receiver.');
  }

  const entries = new Set(paths.split(/\r?\n/));
  if (!entries.has('assets/index.android.bundle') || !entries.has('classes.dex')) {
    throw new Error('APK is missing the standalone application or JavaScript bundle.');
  }
  const missing = directArmAndIntelAbi.filter(abi => requiredNativeLibraries.some(library => !entries.has(`lib/${abi}/${library}`)));
  if (missing.length) throw new Error(`APK is missing the Android JavaScript or WebRTC runtime for ${missing.join(', ')}.`);
}

export function verifyApkElfAlignment(apk, java) {
  const result = spawnSync(java, [elfVerifierSource, apk], { encoding: 'utf8', timeout: 120_000, maxBuffer: 1024 * 1024 });
  const count = result.stdout?.trim();
  if (result.status === 0 && /^[1-9]\d*$/.test(count ?? '')) return Number(count);
  const detail = result.stderr?.split(/\r?\n/).find(line => line.startsWith('APK ELF verification: '));
  throw new Error(detail ?? 'Unable to verify APK ELF alignment. Check that JAVA_HOME points to JDK 17 or later.');
}

// The native libraries in the universal APK move in 16 KiB increments. Hashing
// pages first lets Android slide a block over the old APK without rereading it.
// 384 x 16 bytes still fit in the 16 KiB JWS after both base64url encodings.
const pageBytes = 16 * 1024;
const maxBlocks = 384;

export async function hashAndroidApk(chunks, sizeBytes) {
  const blockBytes = Math.max(32, Math.ceil(sizeBytes / (maxBlocks * pageBytes))) * pageBytes;
  const whole = createHash('sha256');
  const hashes = [];
  let page = createHash('sha256');
  let block = createHash('sha256');
  let bytes = 0;
  for await (const chunk of chunks) {
    if (bytes + chunk.length > sizeBytes) throw new Error('APK changed during verification.');
    whole.update(chunk);
    for (let offset = 0; offset < chunk.length;) {
      const count = Math.min(pageBytes - bytes % pageBytes, chunk.length - offset);
      page.update(chunk.subarray(offset, offset + count));
      bytes += count;
      offset += count;
      if (bytes % pageBytes === 0) {
        block.update(page.digest());
        page = createHash('sha256');
      }
      if (bytes % blockBytes === 0) {
        hashes.push(block.digest().subarray(0, 16));
        block = createHash('sha256');
      }
    }
  }
  if (bytes !== sizeBytes) throw new Error('APK changed during verification.');
  // A short final block is always downloaded. The full digest covers every byte.
  const sha256 = whole.digest('hex');
  if (!hashes.length) return { sha256 };
  return { sha256, blockMapV1: { blockBytes, hashes: Buffer.concat(hashes).toString('base64url') } };
}

export function matchesAndroidDigests(release, computed) {
  const map = release.blockMapV1;
  if (release.sha256 !== computed.sha256) return false;
  if (map === undefined) return true; // Releases signed before incremental downloads.
  return computed.blockMapV1 !== undefined && map?.blockBytes === computed.blockMapV1.blockBytes &&
    map.hashes === computed.blockMapV1.hashes;
}

export async function inspectAndroidReleaseApk({ apk, previousVersionCode, channelUrl, betaChannelUrl, githubRepository }) {
  const { aapt, apksigner, java, zipalign } = androidTools();
  const signedFile = resolve(apk);
  const apkBefore = statSync(signedFile);
  if (!apkBefore.isFile() || apkBefore.size < minApkBytes || apkBefore.size > maxApkBytes) throw new Error('APK size is outside updater limits.');
  const badging = execute(aapt, ['dump', 'badging', signedFile], 'Unable to read the APK manifest.');
  const verification = execute(java, ['-jar', apksigner, 'verify', '--min-sdk-version', '24', '--verbose', '--print-certs', signedFile],
    'Android APK signature verification failed.');
  const release = readVerifiedApkInfo(badging, verification, previousVersionCode);
  if (channelUrl || githubRepository) {
    if (channelUrl && githubRepository) throw new Error('Verify a single Android update source.');
    const tree = execute(aapt, ['dump', 'xmltree', signedFile, 'AndroidManifest.xml'], 'Unable to read the APK application metadata.');
    const permissions = execute(aapt, ['dump', 'permissions', signedFile], 'Unable to read the APK installation permissions.');
    if (githubRepository) verifyApkGitHubRepository(tree, githubRepository);
    else verifyApkUpdateChannels(tree, channelUrl, betaChannelUrl);
    if (!/^uses-permission: name='android\.permission\.REQUEST_INSTALL_PACKAGES'\r?$/m.test(permissions)) {
      throw new Error('APK must embed the Android install permission.');
    }
    const paths = execute(aapt, ['list', signedFile], 'Unable to read the APK file list.');
    verifyApkRuntime(badging, tree, paths);
    execute(zipalign, ['-c', '-P', '16', '4', signedFile], 'APK does not have 16 KiB native-library ZIP alignment.');
    verifyApkElfAlignment(signedFile, java);
  }
  const digests = await hashAndroidApk(createReadStream(signedFile), apkBefore.size);
  const apkAfter = statSync(signedFile);
  if (apkBefore.ino !== apkAfter.ino || apkBefore.size !== apkAfter.size ||
      apkBefore.mtimeMs !== apkAfter.mtimeMs || apkBefore.ctimeMs !== apkAfter.ctimeMs) {
    throw new Error('APK changed during verification. Rebuild the signed manifest from the final APK.');
  }
  return { format: 1, packageName, ...release, sizeBytes: apkAfter.size, ...digests };
}

export function signAndroidReleaseManifest(payload, env) {
  const { java } = androidTools(env);
  const body = `${manifestHeader}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  const signature = execute(java, [signerSource, payload.signerSha256],
    'Manifest signing failed. Verify the permanent Android keystore matches the APK signer.', body, env).trim();
  if (!/^[A-Za-z0-9_-]+$/.test(signature)) throw new Error('Invalid response from the manifest signer.');
  const envelope = `${body}.${signature}\n`;
  if (envelope.length > 16_384) throw new Error('Signed Android manifest exceeds the 16 KiB updater limit.');
  return envelope;
}

export async function buildAndroidReleaseManifest(options) {
  const { apk, apkPath, previousVersionCode, output } = options;
  if (existsSync(output)) throw new Error('The signed manifest output already exists.');
  const payload = { ...await inspectAndroidReleaseApk({ apk, previousVersionCode }), apkPath };
  writeFileSync(output, signAndroidReleaseManifest(payload), { flag: 'wx' });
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
