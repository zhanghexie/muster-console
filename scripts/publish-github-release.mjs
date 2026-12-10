import { execFileSync } from 'node:child_process';
import { appendFile, lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  androidApkName, androidUpdateManifestName, githubAndroidVersionCode, verifyGitHubAndroidAssets,
} from '../apps/mobile/scripts/android-github-release.mjs';
import { githubReleaseApi } from './github-release-api.mjs';
import { hashFile } from './release-file-hash.mjs';
import { assertNewerRelease, parseReleaseTag, planRelease } from './release-version.mjs';

const commitPattern = /^[a-f0-9]{40}$/;
const manifestName = 'release-manifest.json';
const androidVersionMarker = /^<!-- muster-console-android-version-code ([1-9]\d{0,9}) -->$/gm;
const updateFiles = ['latest.yml', 'latest-mac.yml', 'latest-linux.yml'];
const installerTypes = {
  windows: ['.exe', '.exe.blockmap'],
  'macos-x64': ['.zip', '.zip.blockmap', '.dmg'],
  'macos-arm64': ['.zip', '.zip.blockmap', '.dmg'],
  linux: ['.appimage', '.deb']
};
const releaseOnlyFiles = new Set([
  'AGENTS.md', 'package.json', 'package-lock.json',
  'scripts/ci-test-scope.mjs', 'scripts/ci-test-scope.test.mjs',
  'scripts/github-release-api.mjs', 'scripts/prepare-release-update-feed.mjs',
  'scripts/publish-github-release.mjs', 'scripts/release-file-hash.mjs',
  'scripts/release-version.mjs', 'scripts/verify-release-artifacts.mjs'
]);

function gitCommand(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trimEnd();
}

function packageFiles(git, commit, version) {
  const pkg = JSON.parse(git('show', `${commit}:package.json`));
  const lock = JSON.parse(git('show', `${commit}:package-lock.json`));
  if (pkg.version !== version || lock.version !== version || lock.packages?.['']?.version !== version) {
    throw new Error(`The package.json and package-lock.json at ${commit} must agree on ${version}.`);
  }
  delete pkg.version;
  delete lock.version;
  delete lock.packages[''].version;
  return { pkg, lock };
}

export function readReleaseRequest(env, inputs, git = gitCommand) {
  const enabled = key => inputs[key] === 'true' || inputs[key] === true;
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main' ||
      !enabled('publish_release') || !enabled('signed_release') || enabled('quality_only')) {
    throw new Error('Publication requires a main workflow dispatch with release artifacts and publication enabled.');
  }
  const channel = inputs.release_channel || 'beta';
  const candidate = parseReleaseTag(inputs.release_tag);
  const sha = inputs.release_commit;
  const notes = typeof inputs.release_notes === 'string' ? inputs.release_notes.replace(/\r\n?/g, '\n').trim() : '';
  const sourceBeta = inputs.promote_beta_tag?.trim() || undefined;
  if (!candidate || !['beta', 'stable'].includes(channel) || (candidate.beta !== null) !== (channel === 'beta')) {
    throw new Error('Use vX.Y.Z-beta.N for Beta or vX.Y.Z for a stable release.');
  }
  if (!commitPattern.test(sha ?? '') || sha !== env.GITHUB_SHA || sha !== git('rev-parse', 'HEAD')) {
    throw new Error('release_commit must be the exact main commit checked out for this run.');
  }
  if (!/^\d+$/.test(env.GITHUB_RUN_ID ?? '') || !notes) throw new Error('A run ID and release notes are required.');
  if (sourceBeta && (channel !== 'stable' || parseReleaseTag(sourceBeta)?.beta == null)) {
    throw new Error('promote_beta_tag must be a Beta tag and is only used for stable releases.');
  }
  const { pkg } = packageFiles(git, sha, candidate.version);
  if (notes.includes('<!-- muster-console-android-version-code')) {
    throw new Error('Release notes cannot set the Android version code marker.');
  }
  const androidVersionCode = enabled('desktop_only') ? null : githubAndroidVersionCode(env.GITHUB_RUN_NUMBER);
  const androidMarker = androidVersionCode === null ? '' :
    '\n<!-- muster-console-android-version-code ' + androidVersionCode + ' -->';
  return {
    candidate, sha, channel, sourceBeta, product: pkg.name, androidVersionCode, repository: env.GITHUB_REPOSITORY,
    body: `${notes}\n\n<!-- muster-console-release ${env.GITHUB_RUN_ID} ${sha} -->${androidMarker}`
  };
}

function verifyBetaSource(git, request, source, sourceSha) {
  if (!commitPattern.test(sourceSha ?? '')) throw new Error(`The published Beta tag ${source.tag} does not identify a commit.`);
  try {
    git('merge-base', '--is-ancestor', sourceSha, request.sha);
  } catch {
    throw new Error(`The source for ${source.tag} must be in the history of the release commit on main.`);
  }
  const changedSources = git('diff', '--name-only', '-z', '--no-renames', sourceSha, request.sha)
    .split('\0').filter(file => file && !releaseOnlyFiles.has(file) && !/^(?:\.github\/workflows|docs|test)\//.test(file));
  if (changedSources.length || !isDeepStrictEqual(
    packageFiles(git, sourceSha, source.version), packageFiles(git, request.sha, request.candidate.version)
  )) {
    const evidence = changedSources.length ? changedSources.slice(0, 8).join(', ') : 'package or dependency configuration';
    throw new Error(`The stable candidate differs from ${source.tag}: ${evidence}. Publish these changes as a Beta first.`);
  }
}

function checkAndroidVersion(request, releases) {
  if (request.androidVersionCode == null) return;
  for (const release of releases) {
    if (release.draft) continue;
    const codes = [...(release.body ?? '').matchAll(androidVersionMarker)].map(match => Number(match[1]));
    const hasManifest = release.assets?.some(asset => asset.name === androidUpdateManifestName);
    if ((hasManifest && !codes.length) || codes.length > 1) {
      throw new Error('Cannot establish the Android version code for ' + release.tag_name + '.');
    }
    if (codes.some(code => code >= request.androidVersionCode)) {
      throw new Error('The Android version code must be above ' + release.tag_name + '. Start a new release run.');
    }
  }
}

export async function checkRelease(request, github, git = gitCommand) {
  const { candidate, sha, channel, body, sourceBeta } = request;
  const releases = await github.releases();
  const matches = releases.filter(release => release.tag_name === candidate.tag);
  const existing = matches[0];
  const taggedSha = await github.tagCommit(candidate.tag);
  if (taggedSha && taggedSha !== sha) {
    throw new Error(`Tag ${candidate.tag} already points at ${taggedSha}. Use a new version for a different commit.`);
  }
  if (matches.length > 1 || (existing && (
    existing.body !== body || existing.prerelease !== (channel === 'beta') ||
    (existing.draft ? !taggedSha && existing.target_commitish !== sha : taggedSha !== sha)
  ))) {
    throw new Error(`Release ${candidate.tag} already belongs to another publication. Inspect its tag and workflow run.`);
  }
  if (existing?.draft === false) return existing;

  assertNewerRelease(candidate, releases);
  checkAndroidVersion(request, releases);
  if (channel === 'stable') {
    const plan = planRelease({ releases, channel, target: sourceBeta });
    if (candidate.tag !== plan.tag) {
      throw new Error(`Promote ${plan.sourceBeta} as ${plan.tag}.`);
    }
    const source = parseReleaseTag(plan.sourceBeta);
    verifyBetaSource(git, request, source, await github.tagCommit(source.tag));
  }
  return existing;
}

function assetSlot(file) {
  if (updateFiles.includes(file)) return file;
  const [platform, filename, extra] = file.split('/');
  if (extra !== undefined || !Object.hasOwn(installerTypes, platform) || !/^[A-Za-z0-9_.-]+$/.test(filename ?? '')) return;
  const type = installerTypes[platform].find(suffix => filename.toLowerCase().endsWith(suffix));
  if (type) return `${platform}/${type}`;
}

async function readBundle(bundle, { candidate, product, repository, androidVersionCode }, certificate) {
  const manifestPath = path.join(bundle, manifestName);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.version !== candidate.version || manifest.product !== product || !Array.isArray(manifest.artifacts)) {
    throw new Error(`The release bundle must describe ${product} ${candidate.version}.`);
  }
  const required = new Set([...updateFiles, ...Object.entries(installerTypes)
    .flatMap(([platform, types]) => types.map(type => `${platform}/${type}`))]);
  const androidFiles = androidVersionCode == null ? [] :
    ['android/' + androidApkName(candidate.version), 'android/' + androidUpdateManifestName];
  androidFiles.forEach(file => required.add(file));
  const assets = new Map();
  for (const { file, bytes, sha256 } of manifest.artifacts) {
    const slot = typeof file === 'string' && (androidFiles.includes(file) ? file : assetSlot(file));
    if (!required.delete(slot) || !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error(`Unexpected or duplicate file in the release manifest: ${file}`);
    }
    const name = path.basename(file);
    const absolute = path.join(bundle, file);
    const details = await lstat(absolute);
    if (assets.has(name) || !details.isFile() || details.size !== bytes ||
        await hashFile(absolute, 'sha256', 'hex') !== sha256) {
      throw new Error(`Bundle file does not match the release manifest: ${file}`);
    }
    assets.set(name, { name, absolute, bytes, sha256 });
  }
  if (required.size) throw new Error(`Release bundle is missing ${[...required].join(', ')}.`);
  if (androidFiles.length) await verifyGitHubAndroidAssets({
    directory: path.join(bundle, 'android'), repository, version: candidate.version, versionCode: androidVersionCode, certificate
  });
  assets.set(manifestName, {
    name: manifestName, absolute: manifestPath, bytes: (await lstat(manifestPath)).size,
    sha256: await hashFile(manifestPath, 'sha256', 'hex')
  });
  return assets;
}

function verifyUploadedAssets(expected, uploaded, allowIncomplete = false) {
  const found = new Map();
  for (const asset of uploaded) {
    const match = expected.get(asset.name);
    if (!match || found.has(asset.name)) throw new Error(`Unexpected or duplicate GitHub asset: ${asset.name}`);
    if (!(allowIncomplete && asset.state === 'starter') &&
        (asset.state !== 'uploaded' || asset.size !== match.bytes || asset.digest !== `sha256:${match.sha256}`)) {
      throw new Error(`GitHub asset does not match the release manifest: ${asset.name}`);
    }
    found.set(asset.name, asset);
  }
  if (!allowIncomplete && found.size !== expected.size) throw new Error('GitHub is missing release assets.');
  return found;
}

export async function publishRelease(request, github, bundle, git = gitCommand, androidCertificate) {
  const expected = await readBundle(bundle, request, androidCertificate);
  const { candidate, sha, channel, body } = request;
  const prerelease = channel === 'beta';
  const existing = await checkRelease(request, github, git);
  if (existing?.draft === false) {
    verifyUploadedAssets(expected, await github.assets(existing.id));
    return existing;
  }
  const release = existing ?? await github.draft({
    tag_name: candidate.tag, target_commitish: sha, name: candidate.tag, body, draft: true, prerelease
  });
  if (!release.draft || release.tag_name !== candidate.tag || release.prerelease !== prerelease || release.body !== body) {
    throw new Error('GitHub did not create the requested release draft.');
  }
  const uploaded = verifyUploadedAssets(expected, await github.assets(release.id), true);
  for (const asset of expected.values()) {
    const previous = uploaded.get(asset.name);
    if (previous?.state === 'uploaded') continue;
    if (previous) await github.deleteStarter(previous.id);
    await github.upload(release.id, asset);
  }
  verifyUploadedAssets(expected, await github.assets(release.id));
  if (!await github.tagCommit(candidate.tag)) await github.createTag(candidate.tag, sha);
  if (await github.tagCommit(candidate.tag) !== sha) throw new Error('The release tag no longer points at the build commit.');

  const published = await github.publish(release.id, { draft: false, prerelease, make_latest: prerelease ? 'false' : 'true' });
  if (published.draft !== false || published.tag_name !== candidate.tag || published.prerelease !== prerelease || published.body !== body) {
    throw new Error('GitHub did not confirm publication of the intended release.');
  }
  return published;
}

async function main() {
  const [command, argument, target] = process.argv.slice(2);
  const env = process.env;
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token) throw new Error('Authenticate the GitHub release request with GH_TOKEN.');
  const github = githubReleaseApi(env.GITHUB_REPOSITORY, token);
  if (command === 'plan') {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    const tags = gitCommand('ls-remote', '--tags', '--refs', 'origin').split('\n')
      .filter(Boolean).map(line => line.split('\trefs/tags/')[1]);
    console.log(JSON.stringify(planRelease({
      releases: await github.releases(), tags, projectVersion: pkg.version, channel: argument, target
    }), null, 2));
    return;
  }
  if (command !== 'check' && (command !== 'publish' || !argument)) {
    throw new Error('Use plan [beta|stable] [target], check, or publish <release bundle>.');
  }
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  const request = readReleaseRequest(env, event.inputs ?? {});
  if (command === 'check') {
    await checkRelease(request, github);
    console.log(`Release request verified for ${request.candidate.tag} at ${request.sha}.`);
    return;
  }
  const release = await publishRelease(request, github, argument);
  const link = `https://github.com/${env.GITHUB_REPOSITORY}/releases/tag/${request.candidate.tag}`;
  console.log(`Published ${request.channel} release ${release.tag_name} at ${link}`);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `Published [${release.tag_name}](${link}).\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
