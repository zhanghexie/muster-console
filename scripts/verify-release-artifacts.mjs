import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { androidUpdateManifestName, verifyGitHubAndroidAssets } from '../apps/mobile/scripts/android-github-release.mjs';
import { prepareReleaseUpdateFeed } from './prepare-release-update-feed.mjs';
import { hashFile } from './release-file-hash.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const matrix = args.includes('--matrix');
const bundleOption = args.indexOf('--bundle');
let bundleDir;
if (bundleOption !== -1) {
  const [, destination] = args.splice(bundleOption, 2);
  if (!matrix || !destination || destination.startsWith('-')) {
    throw new Error('--bundle requires --matrix and a new destination directory.');
  }
  bundleDir = path.resolve(destination);
}
const releaseDir = path.resolve(args.find(arg => arg !== '--matrix') ?? path.join(root, 'release'));
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const supported = /\.(?:exe|dmg|AppImage|deb)$/i;

function collect(dir) {
  if (!fs.existsSync(dir)) return [];
  const result = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (/-unpacked$/i.test(entry.name) || entry.name.endsWith('.app')) continue;
      result.push(...collect(file));
    }
    else if (entry.isFile() && supported.test(entry.name)) result.push(file);
  }
  return result;
}

const files = matrix ? await prepareReleaseUpdateFeed(releaseDir, packageJson.version) : collect(releaseDir);
if (process.env.MUSTER_ANDROID_VERSION_CODE) {
  const certificate = process.env.MUSTER_ANDROID_VERIFICATION_CERTIFICATE || undefined;
  if (!matrix || (bundleDir && certificate)) {
    throw new Error('A public bundle requires the Android release certificate and the platform matrix.');
  }
  files.push(...await verifyGitHubAndroidAssets({
    directory: path.join(releaseDir, 'android'),
    repository: process.env.GITHUB_REPOSITORY,
    version: packageJson.version,
    versionCode: Number(process.env.MUSTER_ANDROID_VERSION_CODE),
    certificate,
  }));
}
if (!files.length) throw new Error(`No release installers found under ${releaseDir}`);
const escapedVersion = packageJson.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const versionToken = new RegExp(`(?:^|[-_.])${escapedVersion}(?:[-_.]|$)`);
const missingVersion = files.filter(file => !file.endsWith('.yml') && path.basename(file) !== androidUpdateManifestName &&
  !versionToken.test(path.basename(file)));
if (missingVersion.length) {
  throw new Error(`Release artifact filename is missing package version ${packageJson.version}: ${missingVersion.map(file => path.basename(file)).join(', ')}`);
}
const artifacts = [];
for (const file of files.sort()) {
  artifacts.push({
    file: path.relative(releaseDir, file).replaceAll(path.sep, '/'),
    bytes: fs.statSync(file).size,
    sha256: await hashFile(file, 'sha256', 'hex')
  });
}
const manifest = { product: packageJson.name, version: packageJson.version, generatedAt: new Date().toISOString(), artifacts };
const manifestName = 'release-manifest.json';
fs.writeFileSync(path.join(releaseDir, manifestName), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
if (bundleDir) {
  fs.mkdirSync(bundleDir);
  for (const name of [...artifacts.map(asset => asset.file), manifestName]) {
    const destination = path.join(bundleDir, name);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(releaseDir, name), destination);
  }
}
console.log(`release artifacts verified: ${artifacts.length} files, version ${packageJson.version}`);
