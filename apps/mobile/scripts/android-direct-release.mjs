import { spawn } from 'node:child_process';
import { X509Certificate, createHash, verify } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  inspectAndroidReleaseApk, manifestHeader, matchesAndroidDigests, maxApkBytes, maxVersionCode, minApkBytes, packageName,
  signAndroidReleaseManifest, validApkPath, validReleaseName,
} from './android-release.mjs';
import { activateAndroidOrigin, stageAndroidOriginAsset } from './android-release-origin.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const hexDigest = /^[a-f0-9]{64}$/;
const commitDigest = /^[a-f0-9]{40}$/;
const manifestLimit = 16_384;
const recordLimit = 65_536;
const resumeProbeLimit = 65_536;
const resumeProbeTimeout = 15_000;
const checkoutRoot = fileURLToPath(new URL('../../../', import.meta.url));

function channelUrl(value) {
  const url = new URL(value);
  if (url.href !== value || value.length > 512 || url.protocol !== 'https:' || url.username || url.password ||
      url.search || url.hash || !url.pathname.endsWith('.jws')) {
    throw new Error('Use the canonical HTTPS .jws URL embedded in the direct APK.');
  }
  return url;
}

function distinctAndroidFeeds(stableValue, betaValue) {
  const stable = channelUrl(stableValue);
  const beta = channelUrl(betaValue);
  if (stable.origin !== beta.origin || stable.href === beta.href) {
    throw new Error('Use distinct stable and Beta Android update URLs on the same HTTPS origin.');
  }
  return { stable, beta };
}

function releaseMatchesChannel(versionName, channel) {
  return channel === 'beta' ? /^\d+\.\d+\.\d+-beta(?:\.[1-9][0-9]*)?$/.test(versionName)
    : /^\d+\.\d+\.\d+$/.test(versionName);
}

function signedHead(bytes, trust, channel) {
  if (!bytes) return null;
  const release = readSignedRelease(bytes, trust);
  if (channel && !releaseMatchesChannel(release.versionName, channel)) {
    throw new Error(`The signed Android manifest describes a release from a different channel than ${channel}.`);
  }
  return release;
}

function lastChannelVersion(stablePrevious, betaPrevious, trust) {
  const stable = signedHead(stablePrevious, trust, 'stable');
  const beta = signedHead(betaPrevious, trust, 'beta');
  if (stable && beta && stable.versionCode === beta.versionCode && stable.sha256 !== beta.sha256) {
    throw new Error('The Android channel manifests reuse a version code for different APKs.');
  }
  return Math.max(stable?.versionCode ?? 0, beta?.versionCode ?? 0);
}

function immutableApkPath({ versionCode, sha256: digest }) {
  return `/android/muster-${versionCode}-${digest}.apk`;
}

export function parseCertificate(bytes) {
  const cert = new X509Certificate(bytes);
  if (cert.publicKey.asymmetricKeyType !== 'rsa' || cert.publicKey.asymmetricKeyDetails.modulusLength < 2048 ||
      /^CN=Android Debug$/mi.test(cert.subject)) {
    throw new Error('Provide the permanent Android APK signing certificate.');
  }
  return { key: cert.publicKey, fingerprint: sha256(cert.raw) };
}

export function readSignedRelease(bytes, trust) {
  const raw = bytes.toString('utf8');
  const [header, body, signature, extra] = raw.trim().split('.');
  const canonical = (part) => typeof part === 'string' && /^[A-Za-z0-9_-]+$/.test(part) &&
    Buffer.from(part, 'base64url').toString('base64url') === part;
  if (bytes.length > manifestLimit || /[^\x09\x0a\x0d\x20-\x7e]/.test(raw) ||
      header !== manifestHeader || !canonical(body) || !canonical(signature) || extra !== undefined ||
      !verify('RSA-SHA256', Buffer.from(`${header}.${body}`), trust.key, Buffer.from(signature, 'base64url'))) {
    throw new Error('Cannot authenticate the Android release manifest with the pinned certificate.');
  }
  const release = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(body, 'base64url')));
  if (release?.format !== 1 || release.packageName !== packageName || release.signerSha256 !== trust.fingerprint ||
      !Number.isSafeInteger(release.versionCode) || release.versionCode < 1 || release.versionCode > maxVersionCode ||
      !validReleaseName(release.versionName) || !validApkPath(release.apkPath) ||
      !Number.isSafeInteger(release.sizeBytes) || release.sizeBytes < minApkBytes || release.sizeBytes > maxApkBytes ||
      typeof release.sha256 !== 'string' || !hexDigest.test(release.sha256)) {
    throw new Error('Android release manifest fields do not match the direct channel.');
  }
  return release;
}

async function limitedFile(file, limit) {
  const info = await stat(file);
  if (!info.isFile() || info.size > limit) throw new Error('Release verification input exceeds its size limit.');
  return readLimited(createReadStream(file, { end: limit }), limit);
}

async function readLimited(stream, limit) {
  const parts = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error('Release verification input exceeds its size limit.');
    parts.push(chunk);
  }
  return Buffer.concat(parts, size);
}

function openHttps(url, timeout, revalidate, additionalHeaders = {}) {
  const headers = { ...additionalHeaders, 'Accept-Encoding': 'identity', ...(revalidate ? { 'Cache-Control': 'no-cache' } : {}) };
  return new Promise((resolve, reject) => {
    get(url, {
      headers,
      rejectUnauthorized: true,
      signal: AbortSignal.timeout(timeout),
    }, resolve).once('error', reject);
  });
}

async function withHttps(url, timeout, { allowMissing = false, revalidate = false }, consume) {
  const response = await openHttps(url, timeout, revalidate);
  try {
    if (allowMissing && response.statusCode === 404) return null;
    if (response.statusCode !== 200) {
      throw new Error(`Expected HTTP 200, got HTTP ${response.statusCode}. Redirects are refused.`);
    }
    const encoding = response.headers['content-encoding'] ?? 'identity';
    if (encoding !== 'identity') {
      throw new Error(`Expected identity content encoding, got ${encoding}. Disable compression for Android update files.`);
    }
    return await consume(response);
  } finally {
    response.destroy();
  }
}

const fetchManifest = (url, { allowMissing = false, revalidate = true } = {}) =>
  withHttps(url, 25_000, { allowMissing, revalidate }, response => readLimited(response, manifestLimit));

async function verifyArtifact(stream, release, tailOffset) {
  const hash = createHash('sha256');
  const tail = tailOffset === undefined ? undefined : createHash('sha256');
  let size = 0;
  for await (const chunk of stream) {
    const start = size;
    size += chunk.length;
    if (size > release.sizeBytes) throw new Error('APK length differs from the approved release.');
    hash.update(chunk);
    if (tail && size > tailOffset) tail.update(chunk.subarray(Math.max(0, tailOffset - start)));
  }
  if (size !== release.sizeBytes || hash.digest('hex') !== release.sha256) {
    throw new Error('APK length or SHA-256 differs from the approved release.');
  }
  return tail?.digest('hex');
}

function validatePlan(plan, trust) {
  if (plan?.format !== 1 || plan.signerSha256 !== trust.fingerprint || !validReleaseName(plan.versionName) ||
      (plan.previousManifest !== null && typeof plan.previousManifest !== 'string')) {
    throw new Error('Android release plan is invalid or uses a different certificate.');
  }
  const url = channelUrl(plan.channelUrl);
  const previous = plan.previousManifest === null ? null : Buffer.from(plan.previousManifest);
  let stableUrl = url;
  let betaUrl;
  let sibling;
  let previousVersionCode;
  if (plan.feeds === undefined) {
    previousVersionCode = signedHead(previous, trust)?.versionCode ?? 0;
  } else {
    if (!plan.feeds || (plan.feeds.previousSiblingManifest !== null && typeof plan.feeds.previousSiblingManifest !== 'string')) {
      throw new Error('The Android release plan must include the signed sibling channel head or record it as absent.');
    }
    const { stable, beta } = distinctAndroidFeeds(plan.feeds.stableUrl, plan.feeds.betaUrl);
    const channel = url.href === stable.href ? 'stable' : url.href === beta.href ? 'beta' : undefined;
    if (!channel) throw new Error('The Android release plan must publish to one of its configured channels.');
    if (!releaseMatchesChannel(plan.versionName, channel)) throw new Error(`The Android version name must match the ${channel} release channel.`);
    stableUrl = stable;
    betaUrl = beta;
    sibling = {
      url: channel === 'stable' ? beta : stable,
      previous: plan.feeds.previousSiblingManifest === null ? null : Buffer.from(plan.feeds.previousSiblingManifest),
    };
    previousVersionCode = channel === 'stable' ? lastChannelVersion(previous, sibling.previous, trust)
      : lastChannelVersion(sibling.previous, previous, trust);
  }
  if (plan.versionCode !== previousVersionCode + 1 || plan.versionCode > maxVersionCode) {
    throw new Error('The next Android version code must follow the signed channel manifests.');
  }
  return { url, stableUrl, betaUrl, previous, sibling, previousVersionCode };
}

const offlineManifest = file => file === '-' ? null : limitedFile(file, manifestLimit);

export async function planDirectRelease({ url, betaUrl, channel = 'stable', trust, versionName, previousFile, previousBetaFile, first }) {
  if (!validReleaseName(versionName) || ((previousFile || previousBetaFile) && first)) {
    throw new Error('Invalid version name or ambiguous initial release.');
  }
  if (channel !== 'stable' && channel !== 'beta') throw new Error('Use Android release channel stable or beta.');
  let endpoint;
  let previous;
  let previousCode;
  let feeds;
  if (betaUrl === undefined) {
    if (channel === 'beta' || previousBetaFile || previousFile === '-') throw new Error('Configure a Beta update URL to plan two Android channels.');
    endpoint = channelUrl(url);
    previous = first ? null : previousFile ? await limitedFile(previousFile, manifestLimit) : await fetchManifest(endpoint);
    previousCode = signedHead(previous, trust)?.versionCode ?? 0;
  } else {
    const { stable, beta } = distinctAndroidFeeds(url, betaUrl);
    if (!releaseMatchesChannel(versionName, channel)) throw new Error(`The Android version name must match the ${channel} release channel.`);
    if (!!previousFile !== !!previousBetaFile) throw new Error('Offline planning requires both previous Android manifests. Use - for an absent channel.');
    const [stablePrevious, betaPrevious] = first ? [null, null] : previousFile
      ? await Promise.all([offlineManifest(previousFile), offlineManifest(previousBetaFile)])
      : await Promise.all([fetchManifest(stable, { allowMissing: true }), fetchManifest(beta, { allowMissing: true })]);
    if (!first && !stablePrevious && !betaPrevious) throw new Error('Both Android feeds are empty. Use --first-release to initialize them.');
    endpoint = channel === 'stable' ? stable : beta;
    previous = channel === 'stable' ? stablePrevious : betaPrevious;
    const previousSibling = channel === 'stable' ? betaPrevious : stablePrevious;
    previousCode = lastChannelVersion(stablePrevious, betaPrevious, trust);
    feeds = { stableUrl: stable.href, betaUrl: beta.href, previousSiblingManifest: previousSibling?.toString('ascii') ?? null };
  }
  const plan = {
    format: 1, channelUrl: endpoint.href, signerSha256: trust.fingerprint, previousManifest: previous?.toString('ascii') ?? null,
    ...(feeds ? { feeds } : {}),
    versionName, versionCode: previousCode + 1,
  };
  validatePlan(plan, trust);
  return plan;
}

export async function prepareDirectRelease({ plan, trust, apk, directory, sourceCommit, signingEnv }) {
  if (sourceCommit !== undefined && !commitDigest.test(sourceCommit)) throw new Error('Use a full Android source commit SHA.');
  const { stableUrl, betaUrl, previousVersionCode } = validatePlan(plan, trust);
  const inspected = await inspectAndroidReleaseApk({ apk, previousVersionCode, channelUrl: stableUrl.href, betaChannelUrl: betaUrl?.href });
  if (inspected.versionCode !== plan.versionCode || inspected.versionName !== plan.versionName ||
      inspected.signerSha256 !== trust.fingerprint) {
    throw new Error('APK version or signer does not match the reviewed Android release plan.');
  }
  const release = { ...inspected, apkPath: immutableApkPath(inspected) };
  const manifest = Buffer.from(signAndroidReleaseManifest(release, signingEnv));
  readSignedRelease(manifest, trust);
  const provenance = sourceCommit ? { sourceCommit } : {};
  const approval = Buffer.from(JSON.stringify({ format: 1, plan, ...provenance, manifestSha256: sha256(manifest) }, null, 2) + '\n');
  const apkName = basename(release.apkPath);
  const destination = join(directory, apkName);
  const manifestFile = join(directory, 'latest.jws');
  const approvalFile = join(directory, 'approval.json');
  await mkdir(directory);
  try {
    await copyFile(apk, destination, constants.COPYFILE_EXCL);
    await verifyArtifact(createReadStream(destination), release);
    await writeFile(manifestFile, manifest, { flag: 'wx' });
    await writeFile(approvalFile, approval, { flag: 'wx' });
  } catch (error) {
    await Promise.allSettled([destination, manifestFile, approvalFile].map(file => rm(file, { force: true })));
    await rmdir(directory).catch(() => {});
    throw error;
  }
  return { approvalSha256: sha256(approval), manifestSha256: sha256(manifest), ...release, ...provenance };
}

function runBuild([command, ...args], cwd, env) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', 2, 2], windowsHide: true });
    child.once('error', fail);
    child.once('close', (code, signal) => {
      if (code === 0) done();
      else fail(new Error(`${basename(command)} failed while building the Android release (${signal ?? code}).`));
    });
  });
}

export function directBuildCommands(android, npmCli, offline, platform = process.platform) {
  const windows = platform === 'win32';
  const npm = npmCli ? [process.execPath, npmCli] : windows ? ['cmd.exe', '/d', '/c', 'npm.cmd'] : ['npm'];
  const gradle = windows ? ['cmd.exe', '/d', '/c', 'gradlew.bat'] : [join(android, 'gradlew')];
  const network = offline ? ['--offline'] : [];
  return {
    install: [...npm, 'ci', '--no-audit', '--no-fund', ...network],
    prebuild: [...npm, 'run', 'prebuild', '--', '--platform', 'android'],
    assemble: [...gradle, ':app:assembleRelease', '--no-daemon', ...network],
  };
}

export function directBuildEnvironment(plan, trust, env, offline) {
  const { stableUrl, betaUrl } = validatePlan(plan, trust);
  if (!env.MUSTER_ANDROID_KEYSTORE || !env.MUSTER_ANDROID_KEYSTORE_PASSWORD || !env.MUSTER_ANDROID_KEY_ALIAS) {
    throw new Error('Configure the Android release keystore, password and alias before starting the build.');
  }
  return {
    ...env, EXPO_NO_DOTENV: '1',
    ...(offline ? { EXPO_OFFLINE: '1' } : {}),
    MUSTER_ANDROID_UPDATE_GITHUB_REPOSITORY: '',
    MUSTER_ANDROID_UPDATE_URL: stableUrl.href,
    MUSTER_ANDROID_BETA_UPDATE_URL: betaUrl?.href ?? '',
    MUSTER_ANDROID_VERSION_CODE: String(plan.versionCode),
    MUSTER_MOBILE_VERSION_NAME: plan.versionName,
    MUSTER_ANDROID_KEYSTORE: resolve(env.MUSTER_ANDROID_KEYSTORE),
  };
}

export async function buildDirectRelease({ plan, trust, sourceCommit, directory, offline }) {
  if (typeof sourceCommit !== 'string' || !commitDigest.test(sourceCommit)) throw new Error('Use a full Android source commit SHA.');
  const signingEnv = directBuildEnvironment(plan, trust, process.env, offline);
  const setupEnv = { ...signingEnv };
  delete setupEnv.MUSTER_ANDROID_KEYSTORE;
  delete setupEnv.MUSTER_ANDROID_KEYSTORE_PASSWORD;
  delete setupEnv.MUSTER_ANDROID_KEY_ALIAS;
  delete setupEnv.MUSTER_ANDROID_KEY_PASSWORD;
  const pathPresent = await lstat(directory).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (pathPresent) throw new Error('Use a new output directory for the Android release candidate.');

  const scratch = await mkdtemp(join(tmpdir(), 'muster-android-direct-'));
  const checkout = join(scratch, 'source');
  const mobile = join(checkout, 'apps', 'mobile');
  const android = join(mobile, 'android');
  const commands = directBuildCommands(android, setupEnv.npm_execpath, offline);
  let checkedOut = false;
  try {
    await runBuild(['git', 'worktree', 'add', '--detach', '--quiet', '--', checkout, sourceCommit], checkoutRoot, setupEnv);
    checkedOut = true;
    await runBuild(commands.install, mobile, setupEnv);
    await runBuild(commands.prebuild, mobile, setupEnv);
    await runBuild(commands.assemble, android, signingEnv);
    const apk = join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
    return await prepareDirectRelease({ plan, trust, apk, directory, sourceCommit, signingEnv });
  } finally {
    if (checkedOut) {
      await runBuild(['git', 'worktree', 'remove', '--force', '--', checkout], checkoutRoot, setupEnv)
        .then(() => { checkedOut = false; })
        .catch(() => console.error(`Could not remove the temporary Android release worktree at ${checkout}.`));
    }
    if (!checkedOut) await rm(scratch, { recursive: true, force: true });
  }
}

async function approvedRelease({ approvalFile, approvalDigest, trust }, live = false) {
  const approvalBytes = await limitedFile(approvalFile, recordLimit);
  if (sha256(approvalBytes) !== approvalDigest) throw new Error('Approval record SHA-256 differs from the reviewed record.');
  const approval = JSON.parse(approvalBytes.toString('utf8'));
  if (approval?.format !== 1 || typeof approval.manifestSha256 !== 'string' || !hexDigest.test(approval.manifestSha256) ||
      (approval.sourceCommit !== undefined && (typeof approval.sourceCommit !== 'string' || !commitDigest.test(approval.sourceCommit)))) {
    throw new Error('Invalid Android release approval record.');
  }
  const feeds = validatePlan(approval.plan, trust);
  const { url } = feeds;
  const directory = dirname(approvalFile);
  const manifest = live ? await fetchManifest(url) : await limitedFile(join(directory, 'latest.jws'), manifestLimit);
  if (sha256(manifest) !== approval.manifestSha256) throw new Error('Manifest bytes differ from the approved manifest.');
  const release = readSignedRelease(manifest, trust);
  if (release.versionCode !== approval.plan.versionCode || release.versionName !== approval.plan.versionName ||
      release.apkPath !== immutableApkPath(release)) {
    throw new Error('Manifest version or immutable APK path differs from the approved plan.');
  }
  return { approval, ...feeds, manifest, release, apk: join(directory, basename(release.apkPath)) };
}

async function verifyLocalApk({ apk, release, stableUrl, betaUrl, previousVersionCode }) {
  const inspected = await inspectAndroidReleaseApk({ apk, previousVersionCode, channelUrl: stableUrl.href, betaChannelUrl: betaUrl?.href });
  if (inspected.signerSha256 !== release.signerSha256 || inspected.versionCode !== release.versionCode ||
      inspected.versionName !== release.versionName || !matchesAndroidDigests(release, inspected) || inspected.sizeBytes !== release.sizeBytes) {
    throw new Error('Local signed APK differs from the approved manifest.');
  }
}

export async function stageDirectRelease(options) {
  const candidate = await approvedRelease(options);
  await verifyLocalApk(candidate);
  const { apk, release } = candidate;
  const stagedPath = await stageAndroidOriginAsset({ origin: options.origin, pathname: release.apkPath, source: apk,
    verify: file => verifyArtifact(createReadStream(file), release) });
  return { apkPath: release.apkPath, stagedPath };
}

export async function activateDirectRelease(options) {
  const { url, previous, sibling, manifest, release } = await approvedRelease(options);
  const manifestPath = await activateAndroidOrigin({ origin: options.origin, pathname: url.pathname, apkPath: release.apkPath,
    manifest, previous, versionCode: release.versionCode, readVersionCode: bytes => readSignedRelease(bytes, options.trust).versionCode,
    sibling: sibling && { pathname: sibling.url.pathname, previous: sibling.previous },
    verify: async file => {
      await verifyArtifact(createReadStream(file), release);
      await verifyPublicApk(url, release);
    } });
  return { versionCode: release.versionCode, manifestPath, manifestSha256: sha256(manifest) };
}

async function verifyPublicManifest(url, expectedDigest) {
  let manifest;
  try {
    manifest = await fetchManifest(url, { revalidate: false });
  } catch (error) {
    throw new Error(`Android update manifest failed on a normal HTTPS request. Check the CDN cache and access rules. ${error.message}`,
      { cause: error });
  }
  if (sha256(manifest) !== expectedDigest) {
    throw new Error('Android update manifest differs from the approved manifest on a normal HTTPS request. Check the CDN cache rules for the manifest.');
  }
}

function strongApkEtag(response) {
  const tags = response.headersDistinct.etag;
  return tags?.length === 1 && /^"[\x21\x23-\x7e]{0,254}"$/.test(tags[0]) ? tags[0] : undefined;
}

function isMultipartByteranges(response) {
  return response.headersDistinct['content-type']?.some(type =>
    type.split(';', 1)[0].trim().toLowerCase() === 'multipart/byteranges');
}

async function verifyApkResume(url, release, { etag, tailDigest, start }) {
  const end = release.sizeBytes - 1;
  const length = release.sizeBytes - start;
  try {
    const response = await openHttps(url, resumeProbeTimeout, false, {
      Range: `bytes=${start}-`,
      'If-Range': etag,
    });
    try {
      const [range, duplicateRange] = response.headersDistinct['content-range'] ?? [];
      const [declaredLength, duplicateLength] = response.headersDistinct['content-length'] ?? [];
      const [encoding, duplicateEncoding] = response.headersDistinct['content-encoding'] ?? [];
      if (response.statusCode !== 206 || strongApkEtag(response) !== etag || duplicateRange !== undefined ||
          range?.trim().toLowerCase() !== `bytes ${start}-${end}/${release.sizeBytes}` ||
          duplicateLength !== undefined || (declaredLength !== undefined && (!/^\d+$/.test(declaredLength) || Number(declaredLength) !== length)) ||
          duplicateEncoding !== undefined || (encoding ?? 'identity').trim().toLowerCase() !== 'identity' ||
          isMultipartByteranges(response)) return false;
      const slice = await readLimited(response, length);
      return slice.length === length && sha256(slice) === tailDigest;
    } finally { response.destroy(); }
  } catch {
    // A valid full download is publishable even when the edge cannot resume it.
    return false;
  }
}

async function verifyPublicApk(url, release) {
  try {
    const apkUrl = new URL(release.apkPath, url);
    const start = Math.max(1, release.sizeBytes - resumeProbeLimit);
    const probe = await withHttps(apkUrl, 600_000, {}, async response => {
      if (response.headersDistinct['content-range']?.length) {
        throw new Error('Remove the Content-Range header from the full HTTP 200 APK response.');
      }
      if (isMultipartByteranges(response)) {
        throw new Error('Serve the full HTTP 200 APK response without the multipart/byteranges media type.');
      }
      if (response.headers['content-length'] !== undefined && Number(response.headers['content-length']) !== release.sizeBytes) {
        throw new Error('Served APK length differs from the approved release.');
      }
      const etag = strongApkEtag(response);
      const tailDigest = await verifyArtifact(response, release, etag ? start : undefined);
      return etag && { etag, tailDigest, start };
    });
    return probe ? await verifyApkResume(apkUrl, release, probe) : false;
  } catch (error) {
    throw new Error(`Android APK verification failed on a normal HTTPS request. Check the public APK route and CDN cache. ${error.message}`,
      { cause: error });
  }
}

export async function verifyDirectRelease(options) {
  const { phase } = options;
  if (!['local', 'asset', 'live'].includes(phase)) throw new Error('Use verification phase local, asset or live.');
  const candidate = await approvedRelease(options, phase === 'live');
  const { approval, url, previous, sibling, release } = candidate;
  let resumeVerified;
  if (phase === 'local') {
    await verifyLocalApk(candidate);
  } else if (phase === 'asset') {
    resumeVerified = await verifyPublicApk(url, release);
    const feeds = sibling ? [{ url, previous }, sibling] : [{ url, previous }];
    await Promise.all(feeds.map(async ({ url: endpoint, previous: approved }) => {
      const current = await fetchManifest(endpoint, { allowMissing: approved === null });
      if (approved === null ? current !== null : !approved.equals(current)) {
        const feed = endpoint === url ? 'current' : 'sibling Android';
        throw new Error(`The ${feed} channel has changed. Plan again before activating this release.`);
      }
    }));
  } else {
    await verifyPublicManifest(url, approval.manifestSha256);
    resumeVerified = await verifyPublicApk(url, release);
    await verifyPublicManifest(url, approval.manifestSha256);
    if (sha256(await fetchManifest(url)) !== approval.manifestSha256) {
      throw new Error('The channel changed while verifying the deployed APK.');
    }
  }
  return { ...release, ...(approval.sourceCommit ? { sourceCommit: approval.sourceCommit } : {}),
    ...(resumeVerified === undefined ? {} : { resumeVerified }) };
}

const optionTypes = {
  cert: 'string', 'channel-url': 'string', 'version-name': 'string', 'previous-manifest': 'string', 'first-release': 'boolean',
  'beta-channel-url': 'string', channel: 'string', 'previous-beta-manifest': 'string',
  plan: 'string', apk: 'string', 'output-dir': 'string', approval: 'string', 'approval-sha256': 'string', phase: 'string',
  commit: 'string', offline: 'boolean', 'origin-dir': 'string',
};
const commandOptions = {
  plan: [['cert', 'channel-url', 'version-name'], ['beta-channel-url', 'channel', 'previous-manifest', 'previous-beta-manifest', 'first-release']],
  prepare: [['cert', 'plan', 'apk', 'output-dir'], []],
  build: [['cert', 'plan', 'commit', 'output-dir'], ['offline']],
  stage: [['cert', 'approval', 'approval-sha256', 'origin-dir'], []],
  activate: [['cert', 'approval', 'approval-sha256', 'origin-dir'], []],
  verify: [['cert', 'approval', 'approval-sha256', 'phase'], []],
};

async function main([command, ...args]) {
  if (!Object.hasOwn(commandOptions, command)) throw new Error('Use android-direct-release.mjs plan, build, prepare, stage, activate, or verify.');
  const [required, optional] = commandOptions[command];
  const options = Object.fromEntries([...required, ...optional].map(name => [name, { type: optionTypes[name] }]));
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  if (required.some(name => !values[name]) || new Set(tokens.map(token => token.name)).size !== tokens.length) {
    throw new Error(`Pass each required option for ${command} once: ${required.map(name => `--${name}`).join(' ')}.`);
  }
  const trust = parseCertificate(await limitedFile(values.cert, manifestLimit));
  if (command === 'plan') {
    return planDirectRelease({ url: values['channel-url'], trust, versionName: values['version-name'],
      betaUrl: values['beta-channel-url'], channel: values.channel,
      previousFile: values['previous-manifest'], previousBetaFile: values['previous-beta-manifest'], first: values['first-release'] });
  }
  if (command === 'prepare' || command === 'build') {
    const plan = JSON.parse((await limitedFile(values.plan, recordLimit)).toString('utf8'));
    if (command === 'build') {
      return buildDirectRelease({ plan, trust, sourceCommit: values.commit, directory: resolve(values['output-dir']), offline: values.offline });
    }
    return prepareDirectRelease({ plan, trust, apk: values.apk, directory: values['output-dir'] });
  }
  const candidate = { approvalFile: values.approval, approvalDigest: values['approval-sha256'], trust };
  if (command === 'stage' || command === 'activate') {
    const options = { ...candidate, origin: values['origin-dir'] };
    return command === 'stage' ? stageDirectRelease(options) : activateDirectRelease(options);
  }
  return verifyDirectRelease({ ...candidate, phase: values.phase });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Android direct release verification failed.');
    process.exitCode = 1;
  }
}
