import { createReadStream } from 'node:fs';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseReleaseTag } from '../../../scripts/release-version.mjs';
import { parseCertificate, readSignedRelease } from './android-direct-release.mjs';
import {
  hashAndroidApk, inspectAndroidReleaseApk, matchesAndroidDigests, maxVersionCode, signAndroidReleaseManifest, validApkPath,
} from './android-release.mjs';

const certificatePath = fileURLToPath(new URL('./android-release-certificate.pem', import.meta.url));
const manualVersionCode = 1;

export const androidUpdateManifestName = 'android-update.jws';

export function androidApkName(version) {
  return 'Muster-Android-' + version + '.apk';
}

export function githubAndroidApkPath(repository, version) {
  const tag = parseReleaseTag('v' + version);
  if (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(repository ?? '') || !tag) {
    throw new Error('Provide a GitHub repository and a stable or Beta release version.');
  }
  const path = '/' + repository + '/releases/download/' + tag.tag + '/' + androidApkName(version);
  if (!validApkPath(path)) throw new Error('The GitHub APK path does not fit the signed Android manifest.');
  return path;
}

export function githubAndroidVersionCode(runNumber) {
  if (!/^[1-9]\d{0,9}$/.test(runNumber ?? '')) throw new Error('Android packaging requires a GitHub workflow run number.');
  const code = Number(runNumber) + manualVersionCode;
  if (code > maxVersionCode) throw new Error('The Android version code exceeds the platform limit.');
  return code;
}

export async function verifyGitHubAndroidAssets({
  directory, repository, version, versionCode, certificate = certificatePath,
}) {
  const apk = join(directory, androidApkName(version));
  const manifest = join(directory, androidUpdateManifestName);
  const [apkStat, manifestStat, cert] = await Promise.all([lstat(apk), lstat(manifest), readFile(certificate)]);
  if (!apkStat.isFile() || !manifestStat.isFile() || manifestStat.size > 16_384) {
    throw new Error('The Android release requires the APK and a bounded signed update manifest.');
  }
  const release = readSignedRelease(await readFile(manifest), parseCertificate(cert));
  if (release.versionName !== version || release.versionCode !== versionCode || release.sizeBytes !== apkStat.size ||
      release.apkPath !== githubAndroidApkPath(repository, version) ||
      !matchesAndroidDigests(release, await hashAndroidApk(createReadStream(apk), release.sizeBytes))) {
    throw new Error('The signed Android manifest does not match the planned GitHub Release and APK bytes.');
  }
  return [apk, manifest];
}

async function stageGitHubAndroidRelease({
  apk, repository, version, versionCode, certificate = certificatePath,
}) {
  if (basename(apk) !== androidApkName(version)) throw new Error('Use the versioned Android release APK filename.');
  const apkPath = githubAndroidApkPath(repository, version);
  const trust = parseCertificate(await readFile(certificate));
  const release = await inspectAndroidReleaseApk({ apk, previousVersionCode: manualVersionCode, githubRepository: repository });
  if (release.versionName !== version || release.versionCode !== versionCode || release.signerSha256 !== trust.fingerprint) {
    throw new Error('The Android APK version or signing identity does not match the release.');
  }
  const envelope = signAndroidReleaseManifest({ ...release, apkPath }, process.env);
  readSignedRelease(Buffer.from(envelope), trust);
  await writeFile(join(dirname(apk), androidUpdateManifestName), envelope, { flag: 'wx' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [apk, certificate] = process.argv.slice(2);
  const { GITHUB_REPOSITORY: repository, MUSTER_MOBILE_VERSION_NAME: version, MUSTER_ANDROID_VERSION_CODE } = process.env;
  if (!apk || !version) throw new Error('Provide the APK and the Android release version.');
  await stageGitHubAndroidRelease({
    apk: resolve(apk), certificate, repository, version, versionCode: Number(MUSTER_ANDROID_VERSION_CODE),
  });
}
