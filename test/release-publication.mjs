import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { githubReleaseApi } from '../scripts/github-release-api.mjs';
import { checkRelease, publishRelease, readReleaseRequest } from '../scripts/publish-github-release.mjs';
import { planRelease } from '../scripts/release-version.mjs';

const published = (tag, draft = false) => ({ tag_name: tag, draft, prerelease: tag.includes('-beta.') });
const candidates = [published('v0.1.36-beta.9'), published('v0.1.36-beta.10'), published('v0.1.35')];
const reserved = [...candidates, published('v0.1.36-beta.12', true)];
assert.equal(planRelease({ releases: reserved, tags: ['v0.1.36-beta.13'] }).tag, 'v0.1.36-beta.14');
assert.equal(planRelease({ releases: [], tags: [], projectVersion: '0.1.36-beta.1' }).tag, 'v0.1.36-beta.1');
assert.equal(planRelease({ releases: reserved, channel: 'stable' }).sourceBeta, 'v0.1.36-beta.10');
assert.equal(planRelease({ releases: reserved, tags: ['v0.1.36'], channel: 'stable' }).alreadyReserved, true);
assert.equal(planRelease({ releases: reserved, channel: 'stable', target: 'v0.1.36-beta.9' }).sourceBeta, 'v0.1.36-beta.9');
assert.throws(() => planRelease({ releases: reserved, channel: 'stable', target: 'v0.1.36-beta.12' }), /published Beta/);
const afterPromotion = [...reserved, published('v0.1.36')];
assert.equal(planRelease({ releases: afterPromotion, channel: 'stable' }).alreadyPublished, true);
assert.equal(planRelease({ releases: afterPromotion, tags: [] }).tag, 'v0.1.37-beta.1');
assert.throws(() => planRelease({ releases: afterPromotion, tags: [], target: '0.1.36' }), /stable tag/);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-release-publication-'));
const repository = path.join(temp, 'source');
const githubPath = '/repos/fixture/muster-console/';
const hash = contents => createHash('sha256').update(contents).digest('hex');
const gitEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(temp, 'gitconfig')
};
const git = (...args) => execFileSync('git', args, { cwd: repository, env: gitEnv, encoding: 'utf8' }).trimEnd();
function commit(version) {
  const packageIdentity = { name: 'muster-console', version };
  fs.writeFileSync(path.join(repository, 'package.json'), JSON.stringify(packageIdentity));
  fs.writeFileSync(path.join(repository, 'package-lock.json'), JSON.stringify({
    ...packageIdentity, packages: { '': packageIdentity }
  }));
  git('add', '.');
  git('commit', '-qm', version);
  return git('rev-parse', 'HEAD');
}

function makeBundle(version) {
  const bundle = path.join(temp, version);
  const files = [
    'latest.yml', 'latest-mac.yml', 'latest-linux.yml',
    'windows/Muster-Setup.exe', 'windows/Muster-Setup.exe.blockmap',
    'macos-x64/Muster-x64.zip', 'macos-x64/Muster-x64.zip.blockmap', 'macos-x64/Muster-x64.dmg',
    'macos-arm64/Muster-arm64.zip', 'macos-arm64/Muster-arm64.zip.blockmap', 'macos-arm64/Muster-arm64.dmg',
    'linux/Muster.AppImage', 'linux/Muster.deb'
  ];
  const artifacts = files.map(file => {
    const contents = Buffer.from(file);
    const destination = path.join(bundle, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, contents);
    return { file, bytes: contents.length, sha256: hash(contents) };
  });
  fs.writeFileSync(path.join(bundle, 'release-manifest.json'), JSON.stringify({ product: 'muster-console', version, artifacts }));
  return bundle;
}

function githubFixture(betaSha) {
  const releases = candidates.map(release => ({ ...release }));
  const tags = new Map([['v0.1.36-beta.10', betaSha]]);
  const assets = new Map();
  const writes = [];
  const state = { interrupt: undefined, corruptDigest: undefined, publishOptions: undefined };
  const api = githubReleaseApi('fixture/muster-console', 'fixture-token', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    assert.ok(url.pathname.startsWith(githubPath));
    const resource = url.pathname.slice(githubPath.length);
    const { method } = options;
    const body = typeof options.body === 'string' ? JSON.parse(options.body) : undefined;
    if (method === 'GET') {
      assert.equal(url.hostname, 'api.github.com');
      if (resource === 'releases') return Response.json(releases);
      if (resource.startsWith('git/ref/tags/')) {
        const sha = tags.get(resource.split('/').at(-1));
        return sha ? Response.json({ object: { sha, type: 'commit' } }) : new Response(null, { status: 404 });
      }
      if (/^releases\/\d+\/assets$/.test(resource)) return Response.json([...assets.values()]);
    }
    if (method === 'POST' && resource === 'releases') {
      assert.equal(body.draft, true);
      const created = { ...body, id: 100 };
      releases.push(created);
      writes.push('create draft');
      return Response.json(created);
    }
    if (method === 'POST' && resource.endsWith('/assets')) {
      assert.equal(url.hostname, 'uploads.github.com');
      assert.equal(releases.at(-1).draft, true);
      const chunks = [];
      for await (const chunk of options.body) chunks.push(chunk);
      const content = Buffer.concat(chunks);
      const name = url.searchParams.get('name');
      assert.equal(content.length, Number(options.headers['Content-Length']));
      assert.equal(assets.has(name), false, 'a retried upload must not overwrite verified bytes');
      const asset = { name, id: writes.length + 1, state: 'uploaded', size: content.length, digest: `sha256:${hash(content)}` };
      writes.push(`upload ${name}`);
      if (state.interrupt === name) {
        assets.set(name, { ...asset, state: 'starter', size: 0, digest: null });
        return new Response(null, { status: 502 });
      }
      if (state.corruptDigest === name) asset.digest = 'sha256:invalid';
      assets.set(name, asset);
      return Response.json(asset);
    }
    if (method === 'DELETE') {
      const id = Number(resource.split('/').at(-1));
      const asset = [...assets.values()].find(item => item.id === id);
      assert.equal(asset?.state, 'starter');
      assets.delete(asset.name);
      writes.push(`clear starter ${asset.name}`);
      return new Response(null, { status: 204 });
    }
    if (method === 'POST' && resource === 'git/refs') {
      assert.equal(assets.size, 14);
      tags.set(body.ref.split('/').at(-1), body.sha);
      writes.push('create tag');
      return Response.json({});
    }
    if (method === 'PATCH' && resource === 'releases/100') {
      assert.equal(tags.get(releases.at(-1).tag_name), releases.at(-1).target_commitish);
      assert.equal(assets.size, 14);
      writes.push('publish');
      state.publishOptions = body;
      Object.assign(releases.at(-1), body);
      return Response.json(releases.at(-1));
    }
    assert.fail(`Unexpected GitHub request ${method} ${resource}`);
  });
  return { api, releases, tags, assets, writes, state };
}

function request(sha, version, channel, options = {}) {
  return readReleaseRequest({
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: sha, GITHUB_RUN_ID: '42', ...options.env
  }, {
    publish_release: 'true', signed_release: 'true', release_channel: channel,
    release_commit: sha, release_tag: `v${version}`, release_notes: '## 修复\n\n- 一个修复。', ...options.inputs
  }, git);
}

try {
  fs.mkdirSync(repository);
  git('init', '-q', '--initial-branch=main');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'release-test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(repository, 'product.txt'), 'tested Beta code');
  const betaSha = commit('0.1.36-beta.10');
  fs.mkdirSync(path.join(repository, 'docs'));
  fs.writeFileSync(path.join(repository, 'docs/release.md'), 'release instructions');
  const stableSha = commit('0.1.36');
  const stable = request(stableSha, '0.1.36', 'stable');
  assert.throws(() => request(stableSha, '0.1.36', 'stable', { env: { GITHUB_REF: 'refs/heads/dev' } }), /requires a main/);
  assert.throws(() => request(stableSha, '0.1.36', 'beta'), /vX.Y.Z-beta.N/);
  assert.throws(() => request(stableSha, '0.1.37', 'stable'), /must agree/);

  const remote = githubFixture(betaSha);
  assert.equal(await checkRelease(stable, remote.api, git), undefined);
  assert.deepEqual(remote.writes, []);
  const stableBundle = makeBundle('0.1.36');
  const installer = path.join(stableBundle, 'linux/Muster.deb');
  const installerBytes = fs.readFileSync(installer);
  fs.writeFileSync(installer, Buffer.alloc(installerBytes.length));
  await assert.rejects(publishRelease(stable, remote.api, stableBundle, git), /does not match the release manifest/);
  assert.deepEqual(remote.writes, []);
  fs.writeFileSync(installer, installerBytes);

  const corrupt = githubFixture(betaSha);
  corrupt.state.corruptDigest = 'Muster.deb';
  await assert.rejects(publishRelease(stable, corrupt.api, stableBundle, git), /GitHub asset does not match.*Muster.deb/);
  assert.equal(corrupt.releases.at(-1).draft, true);
  assert.equal(corrupt.tags.has('v0.1.36'), false);

  remote.state.interrupt = 'latest-mac.yml';
  await assert.rejects(publishRelease(stable, remote.api, stableBundle, git), /\(502\)/);
  assert.equal(remote.releases.at(-1).draft, true);
  assert.equal(remote.tags.has('v0.1.36'), false);
  remote.state.interrupt = undefined;
  const completed = await publishRelease(stable, remote.api, stableBundle, git);
  assert.equal(completed.draft, false);
  assert.equal(completed.tag_name, 'v0.1.36');
  assert.deepEqual(remote.state.publishOptions, { draft: false, prerelease: false, make_latest: 'true' });
  assert.equal(remote.writes.filter(event => event === 'upload latest.yml').length, 1);
  assert.ok(remote.writes.includes('clear starter latest-mac.yml'));
  const writeCount = remote.writes.length;
  await publishRelease(stable, remote.api, stableBundle, git);
  assert.equal(remote.writes.length, writeCount);

  fs.writeFileSync(path.join(repository, 'product.txt'), 'untested product change');
  git('add', 'product.txt');
  git('commit', '-qm', 'Untested product change');
  const changed = request(git('rev-parse', 'HEAD'), '0.1.36', 'stable');
  const fresh = githubFixture(betaSha);
  await assert.rejects(checkRelease(changed, fresh.api, git), /differs from v0.1.36-beta.10: product.txt/);
  fresh.tags.set('v0.1.36', betaSha);
  await assert.rejects(checkRelease(changed, fresh.api, git), /already points at/);
  assert.deepEqual(fresh.writes, []);

  const nextBeta = request(commit('0.1.37-beta.1'), '0.1.37-beta.1', undefined);
  const preview = githubFixture(betaSha);
  await publishRelease(nextBeta, preview.api, makeBundle('0.1.37-beta.1'), git);
  assert.deepEqual(preview.state.publishOptions, { draft: false, prerelease: true, make_latest: 'false' });
  console.log('release-publication: version planning, artifact integrity, and resumable GitHub publishing passed');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
