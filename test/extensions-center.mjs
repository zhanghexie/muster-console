import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-center-'));
try {
  const compile = createSharedCompiler(repo, path.join(temp, 'compiled'));
  const { DEFAULT_EXTENSION_CENTER_URL, ExtensionCenterService } = await import(pathToFileURL(compile('main/extensions/extensionCenter.ts')));
  const { ExtensionPackageCatalog } = await import(pathToFileURL(compile('main/extensions/extensionPackageCatalog.ts')));
  const { ExtensionSourceLayout } = await import(pathToFileURL(compile('main/extensions/extensionSourceLayout.ts')));
  const { ExtensionDevelopmentTrustStore } = await import(pathToFileURL(compile('main/extensions/extensionDevelopmentTrust.ts')));
  const { captureExtensionPackageAsync, fingerprintExtensionSnapshot } = await import(pathToFileURL(compile('main/extensions/extensionPackageSnapshot.ts')));
  const userData = path.join(temp, 'profile');
  const globalRoot = path.join(userData, 'extensions', 'global');
  const layout = new ExtensionSourceLayout({ userData, globalRoot });
  const catalog = new ExtensionPackageCatalog({ layout });
  const bundledRoot = path.join(repo, 'resources', 'extensions');
  const center = new ExtensionCenterService(userData, globalRoot, catalog, { catalogUrl: null, bundledRoot });
  const previousCenterUrl = process.env.MUSTER_EXTENSION_CENTER_URL;
  const previousCenterLocal = process.env.MUSTER_EXTENSION_CENTER_LOCAL;
  delete process.env.MUSTER_EXTENSION_CENTER_URL;
  delete process.env.MUSTER_EXTENSION_CENTER_LOCAL;
  let defaultCatalogRequest;
  const defaultCenter = new ExtensionCenterService(userData, globalRoot, catalog, {
    token: 'fixture-token',
    fetchImpl: async (url, options) => {
      defaultCatalogRequest = String(url);
      const headers = new Headers(options.headers);
      assert.equal(headers.get('Authorization'), null);
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify({ schemaVersion: 1, releases: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  assert.deepEqual(await defaultCenter.listCatalog(), { source: 'cloudflare', releases: [] });
  assert.equal(defaultCatalogRequest, DEFAULT_EXTENSION_CENTER_URL);
  if (previousCenterUrl === undefined) delete process.env.MUSTER_EXTENSION_CENTER_URL;
  else process.env.MUSTER_EXTENSION_CENTER_URL = previousCenterUrl;
  if (previousCenterLocal === undefined) delete process.env.MUSTER_EXTENSION_CENTER_LOCAL;
  else process.env.MUSTER_EXTENSION_CENTER_LOCAL = previousCenterLocal;
  const { source: bundledSource, releases } = await center.listCatalog();
  assert.equal(bundledSource, 'bundled');
  assert.equal(releases[0].category, 'productivity');
  assert.equal(releases[0].icon, 'builtin-extension:daily-report');
  assert.deepEqual(releases.map(release => release.extensionId), ['daily-report']);
  assert.ok(releases.every(release => release.sourceKind === 'center'));
  const target = releases.find(release => !release.installed);
  assert.ok(target);
  const installed = await center.install(target.packageKey);
  assert.equal(installed.extensionId, target.extensionId);
  assert.equal(installed.installed, true);
  await catalog.syncGlobal();
  const after = (await center.list()).find(release => release.packageKey === target.packageKey);
  assert.equal(after?.installed, true);
  assert.equal(fs.existsSync(layout.global(target.extensionId).directory), true);
  const shipped = catalog.get('global', target.extensionId);
  const runtime = new ExtensionDevelopmentTrustStore(userData, center);
  assert.equal(await runtime.ensureCanRun(shipped), true, 'a matching shipped copy can run offline on a fresh profile');
  assert.equal(runtime.canRun(shipped), true);
  assert.equal(runtime.isTrusted(shipped), false, 'bundled provenance does not grant MCP consent');
  assert.equal(runtime.canRun({ ...shipped, directory: path.join(temp, 'other') }), false);
  const localEdit = path.join(shipped.directory, 'local-edit.txt');
  await fs.promises.writeFile(localEdit, 'Local edit');
  await catalog.syncGlobal();
  assert.equal(await runtime.ensureCanRun(catalog.get('global', shipped.extensionId)), false, 'the built-in ID does not authorize changed package bytes');
  await fs.promises.rm(localEdit);
  await catalog.syncGlobal();
  const uninstalled = await center.uninstall(target.packageKey);
  assert.equal(uninstalled.uninstalled, true);
  assert.equal(fs.existsSync(layout.global(target.extensionId).directory), false);
  const remoteRoot = path.join(temp, 'remote-profile');
  const remoteLayout = new ExtensionSourceLayout({ userData: remoteRoot, globalRoot: path.join(remoteRoot, 'extensions', 'global') });
  const remoteCatalog = new ExtensionPackageCatalog({ layout: remoteLayout });
  const sourceLayout = new ExtensionSourceLayout({ userData: repo, globalRoot: path.join(repo, 'resources', 'extensions') });
  const source = await sourceLayout.discover({ scope: 'global', extensionId: 'daily-report' });
  const snapshot = await captureExtensionPackageAsync(source.descriptor.directory);
  const artifact = Buffer.from(JSON.stringify({ schemaVersion: 1, extensionId: 'daily-report', fingerprint: snapshot.fingerprint, directories: snapshot.directories, files: snapshot.files.map(file => ({ path: file.path, bytesBase64: file.bytes.toString('base64'), ...(file.executable ? { executable: true } : {}) })) }));
  const { createHash } = await import('node:crypto');
  const remoteCatalogJson = JSON.stringify({ schemaVersion: 1, releases: [{ packageKey: 'muster/daily-report', publisherId: 'muster', extensionId: 'daily-report', name: source.manifest.name, description: source.manifest.description, version: source.manifest.version, fingerprint: source.fingerprint, packageUrl: 'https://gitlab.example.test/packages/daily-report.json', sha256: createHash('sha256').update(artifact).digest('hex'), publisherName: 'Muster', repositoryUrl: 'https://gitlab.example.test/muster/metaagent-workbench', license: 'MIT', releaseNotes: '修复日报同步。', readme: '# 工作日报\n\n通过 AI 和人共同管理日报待办。', updatedAt: '2026-11-16T00:00:00Z', screenshots: ['https://gitlab.example.test/assets/daily-report.png'] }] });
  let cacheNow = 0, cacheRequests = 0, offline = false, releaseCacheRequest;
  const cacheGate = new Promise(resolve => { releaseCacheRequest = resolve; });
  const cacheCenter = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
    catalogUrl: 'https://gitlab.example.test/catalog-cache.json', catalogTtlMs: 100, now: () => cacheNow,
    token: 'fixture-token',
    fetchImpl: async (_url, options) => {
      assert.equal(new Headers(options.headers).get('Authorization'), null);
      assert.equal(new Headers(options.headers).get('PRIVATE-TOKEN'), null);
      cacheRequests++;
      if (cacheRequests === 1) await cacheGate;
      if (offline) throw new Error('offline');
      return new Response(remoteCatalogJson, { status: 200, headers: { 'content-type': 'application/json' } });
    }
  });
  const firstCacheRead = cacheCenter.list(), secondCacheRead = cacheCenter.list();
  assert.equal(cacheRequests, 1, 'concurrent catalog reads share one request');
  releaseCacheRequest();
  const [firstCached, secondCached] = await Promise.all([firstCacheRead, secondCacheRead]);
  assert.equal(firstCached[0].packageKey, secondCached[0].packageKey);
  cacheNow = 50;
  await cacheCenter.list();
  assert.equal(cacheRequests, 1, 'fresh catalog is served from TTL cache');
  offline = true; cacheNow = 200;
  const staleCached = await cacheCenter.listCatalog({ force: true });
  assert.equal(staleCached.source, 'remote');
  assert.equal(staleCached.releases[0].packageKey, 'muster/daily-report', 'failed refresh preserves the last successful catalog and source');
  const fileCatalog = path.join(temp, 'catalog.json');
  fs.writeFileSync(fileCatalog, JSON.stringify({ schemaVersion: 1, releases: [] }));
  const fileCenter = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, { catalogUrl: pathToFileURL(fileCatalog).href });
  assert.deepEqual(await fileCenter.listCatalog(), { source: 'file', releases: [] });
  let packageDownload = Promise.withResolvers();
  let compressed = true;
  const remote = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
    catalogUrl: 'https://gitlab.example.test/catalog.json',
    fetchImpl: async (url, { signal }) => {
      if (url.endsWith('catalog.json')) return new Response(remoteCatalogJson);
      const headers = compressed ? { 'content-encoding': 'br', 'content-length': '64' } : { 'content-length': String(artifact.length) };
      return new Response(new ReadableStream({
        start(body) {
          signal.addEventListener('abort', () => body.error(signal.reason), { once: true });
          packageDownload.resolve({ body, signal });
        },
      }), { headers });
    },
  });
  const remoteRelease = await remote.list();
  assert.equal(remoteRelease[0].packageUrl, 'https://gitlab.example.test/packages/daily-report.json');
  assert.equal(remoteRelease[0].publisherName, 'Muster');
  assert.equal(remoteRelease[0].releaseNotes, '修复日报同步。');
  assert.deepEqual(remoteRelease[0].screenshots, ['https://gitlab.example.test/assets/daily-report.png']);
  // Advance the request and stream clocks together, including the former absolute timeout.
  mock.timers.enable({ apis: ['setTimeout'] });
  const timeout = mock.method(AbortSignal, 'timeout', ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
    return controller.signal;
  });
  let remoteInstalled;
  try {
    const middle = Math.floor(artifact.length / 2);
    const stalledProgress = [];
    const stalled = remote.install('muster/daily-report', next => stalledProgress.push(next));
    stalled.catch(() => {});
    const stalledDownload = await packageDownload.promise;
    await setImmediate();
    mock.timers.tick(20_000);
    stalledDownload.body.enqueue(artifact.subarray(0, middle));
    await setImmediate();
    assert.equal(stalledProgress.at(-1).receivedBytes, middle);
    assert.equal(stalledProgress.at(-1).totalBytes, undefined, 'compressed Content-Length is not the size of the decoded stream');
    mock.timers.tick(29_999);
    assert.equal(stalledDownload.signal.aborted, false, 'receiving a chunk resets the idle window');
    mock.timers.tick(1);
    assert.equal(stalledDownload.signal.aborted, true, 'an idle body aborts the request');
    await assert.rejects(stalled, /扩展安装包下载超时/);
    assert.equal(fs.existsSync(remoteLayout.global('daily-report').directory), false, 'an incomplete download is not installed');

    compressed = false;
    packageDownload = Promise.withResolvers();
    const progress = [];
    const installing = remote.install('muster/daily-report', next => progress.push(next));
    installing.catch(() => {});
    const { body, signal } = await packageDownload.promise;
    await setImmediate();
    mock.timers.tick(20_000);
    body.enqueue(artifact.subarray(0, middle));
    await setImmediate();
    mock.timers.tick(20_000);
    assert.equal(signal.aborted, false, 'an active transfer can exceed the old total deadline');
    body.enqueue(artifact.subarray(middle));
    body.close();
    remoteInstalled = await installing;
    assert.deepEqual(progress.slice(0, 3), [
      { phase: 'downloading', receivedBytes: 0 },
      { phase: 'downloading', receivedBytes: 0, totalBytes: artifact.length },
      { phase: 'downloading', receivedBytes: middle, totalBytes: artifact.length },
    ]);
    assert.deepEqual(progress.slice(-3), [
      { phase: 'downloading', receivedBytes: artifact.length, totalBytes: artifact.length },
      { phase: 'verifying' },
      { phase: 'installing' },
    ]);
  } finally {
    timeout.mock.restore();
    mock.timers.reset();
  }
  assert.equal(remoteInstalled.installed, true);
  assert.equal(remoteInstalled.updated, false);
  assert.equal(remoteCatalog.get('global', 'daily-report').downloaded, true);
  assert.equal(remoteCatalog.get('global', 'daily-report').officialRelease, undefined, 'download provenance does not grant runtime trust');
  assert.equal((await remote.list())[0].icon, 'builtin-extension:daily-report', 'old catalog entries inherit the installed manifest icon');
  assert.equal(fs.existsSync(remoteLayout.global('daily-report').directory), true);
  await remoteCatalog.syncGlobal();
  const updateFiles = snapshot.files.map(file => file.path === 'extension.json' ? { ...file, bytes: Buffer.from(file.bytes.toString('utf8').replace(/("version"\s*:\s*)"[^"]+"/, '$1"99.0.0"')) } : { ...file });
  const updateSnapshot = { ...snapshot, files: updateFiles, fingerprint: '' };
  updateSnapshot.fingerprint = fingerprintExtensionSnapshot(updateSnapshot);
  const updateArtifact = Buffer.from(JSON.stringify({ schemaVersion: 1, extensionId: 'daily-report', fingerprint: updateSnapshot.fingerprint, directories: updateSnapshot.directories, files: updateSnapshot.files.map(file => ({ path: file.path, bytesBase64: file.bytes.toString('base64'), ...(file.executable ? { executable: true } : {}) })) }));
  const updateItem = {
    ...JSON.parse(remoteCatalogJson).releases[0],
    version: '99.0.0', fingerprint: updateSnapshot.fingerprint,
    minHostVersion: '0.1.34',
    category: 'productivity',
    previousFingerprints: [snapshot.fingerprint],
    packageUrl: `https://api.github.com/repos/zhanghexie/muster-extension-daily-report/contents/releases/99.0.0.json?ref=${'a'.repeat(40)}`,
    sha256: createHash('sha256').update(updateArtifact).digest('hex'),
    screenshots: undefined,
  };
  const publicCatalogUrl = 'https://raw.githubusercontent.com/zhanghexie/muster-extension-index/main/catalog.json';
  const publicPackageUrl = `https://raw.githubusercontent.com/zhanghexie/muster-extension-daily-report/${'a'.repeat(40)}/releases/99.0.0.json`;
  const mirrorItem = { ...updateItem,
    packageUrl: `https://muster-extension-center.pages.dev/packages/muster/daily-report/99.0.0/${updateItem.sha256}.json`,
    sourcePackageUrl: updateItem.packageUrl,
  };
  for (const mirrorMode of ['pinned', 'legacy', 'body-error']) {
    const legacyMirror = mirrorMode === 'legacy';
    const mirrorRoot = path.join(temp, `mirror-${mirrorMode}`);
    const mirrorLayout = new ExtensionSourceLayout({ userData: mirrorRoot, globalRoot: path.join(mirrorRoot, 'extensions', 'global') });
    const mirrorCatalog = new ExtensionPackageCatalog({ layout: mirrorLayout });
    const requests = [];
    let unavailable = false;
    const item = { ...mirrorItem, ...(legacyMirror ? { sourcePackageUrl: undefined } : {}) };
    const mirrorCenter = new ExtensionCenterService(mirrorRoot, mirrorLayout.globalRoot, mirrorCatalog, {
      catalogUrl: DEFAULT_EXTENSION_CENTER_URL, token: 'must-not-leak', hostVersion: '0.1.34',
      fetchImpl: async (url, options) => {
        requests.push(url);
        assert.equal(new Headers(options.headers).get('Authorization'), null);
        assert.equal(options.redirect, 'error');
        if (unavailable) throw new Error('offline');
        if (url === DEFAULT_EXTENSION_CENTER_URL) return Response.json({ schemaVersion: 1, releases: [item] });
        if (url === mirrorItem.packageUrl) return mirrorMode === 'body-error'
          ? new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1, 2])); controller.error(new Error('connection dropped')); } }))
          : new Response(null, { status: 503 });
        if (url === publicCatalogUrl) return Response.json({ schemaVersion: 1, releases: [updateItem] });
        assert.equal(url, publicPackageUrl);
        return new Response(updateArtifact);
      },
    });
    assert.equal((await mirrorCenter.listCatalog()).source, 'cloudflare');
    await mirrorCenter.install(item.packageKey);
    await mirrorCatalog.syncGlobal();
    const mirrorSubject = { scope: 'global', extensionId: item.extensionId, directory: mirrorLayout.global(item.extensionId).directory, fingerprint: item.fingerprint };
    assert.equal(mirrorCenter.isVerifiedRelease(mirrorSubject), true, 'verified mirror bytes acquire official provenance');
    assert.equal(requests.includes(publicCatalogUrl), legacyMirror, 'only old mirrors need exact identity lookup');
    assert.ok(requests.includes(publicPackageUrl));
    unavailable = true;
    assert.equal((await mirrorCenter.listCatalog({ force: true })).source, 'cloudflare', 'cached provenance retains the actual source');
  }
  for (const patch of [
    { packageUrl: mirrorItem.packageUrl + '?tampered=1' },
    { sourcePackageUrl: updateItem.packageUrl.replace('a'.repeat(40), 'main') },
    { sourcePackageUrl: updateItem.packageUrl.replace('/zhanghexie/', '/attacker/') },
    { publisherId: 'attacker', packageKey: 'attacker/daily-report' },
  ]) {
    const requests = [];
    const invalidMirror = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
      catalogUrl: DEFAULT_EXTENSION_CENTER_URL, token: '', hostVersion: '0.1.34',
      fetchImpl: async url => {
        requests.push(url);
        return Response.json({ schemaVersion: 1, releases: [url === DEFAULT_EXTENSION_CENTER_URL ? { ...mirrorItem, ...patch } : updateItem] });
      },
    });
    assert.equal((await invalidMirror.listCatalog()).source, 'github', 'invalid mirror provenance must fall back');
    assert.deepEqual(requests, [DEFAULT_EXTENSION_CENTER_URL, publicCatalogUrl]);
  }
  let missingLookupCount = 0;
  const missingExactFallback = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
    catalogUrl: DEFAULT_EXTENSION_CENTER_URL, token: '', hostVersion: '0.1.34',
    fetchImpl: async url => {
      if (url === DEFAULT_EXTENSION_CENTER_URL) return Response.json({ schemaVersion: 1, releases: [{ ...mirrorItem, sourcePackageUrl: undefined }] });
      if (url === mirrorItem.packageUrl) return new Response(null, { status: 503 });
      assert.equal(url, publicCatalogUrl, 'fallback must never call REST');
      missingLookupCount++;
      return Response.json({ schemaVersion: 1, releases: [] });
    },
  });
  await assert.rejects(missingExactFallback.install(updateItem.packageKey), /Exact official package fallback is unavailable/);
  assert.equal(missingLookupCount, 1, 'a failed legacy lookup is never retried by an enclosing catch');
  let publicCatalogStatus = 200;
  let githubCatalogStatus = 403;
  const publicRequests = [];
  const anonymousCenter = () => new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
    catalogUrl: DEFAULT_EXTENSION_CENTER_URL, token: '', hostVersion: '0.1.34', bundledRoot,
    fetchImpl: async (url, options) => {
      publicRequests.push({ url, authorization: new Headers(options.headers).get('Authorization'), redirect: options.redirect });
      if (url === publicPackageUrl) return new Response(updateArtifact);
      const status = url === publicCatalogUrl ? publicCatalogStatus : githubCatalogStatus;
      if (status === 200) return Response.json({ schemaVersion: 1, releases: [updateItem] });
      const headers = status === 403 ? { 'x-ratelimit-remaining': '0' } : undefined;
      return new Response(null, { status, headers });
    },
  });
  const anonymous = anonymousCenter();
  const publicListing = await anonymous.listCatalog();
  assert.equal(publicListing.source, 'github');
  assert.equal(publicListing.releases[0].packageUrl, updateItem.packageUrl, 'the transport does not change the recorded release source');
  assert.deepEqual(publicRequests, [{ url: DEFAULT_EXTENSION_CENTER_URL, authorization: null, redirect: 'error' }, { url: publicCatalogUrl, authorization: null, redirect: 'error' }]);
  publicCatalogStatus = 503;
  assert.equal((await anonymous.listCatalog({ force: true })).releases[0].packageKey, updateItem.packageKey, 'if both public endpoints fail, keep the last successful catalog');
  assert.equal((await anonymousCenter().listCatalog()).source, 'bundled', 'a cold public failure falls back without demanding credentials');
  githubCatalogStatus = 200;
  assert.equal((await anonymousCenter().listCatalog()).source, 'bundled', 'the default public chain never calls the Contents API');
  publicCatalogStatus = 200;
  githubCatalogStatus = 403;

  const githubCenter = (item, hostVersion = '0.1.34') => new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
    catalogUrl: DEFAULT_EXTENSION_CENTER_URL,
    token: 'fixture-token',
    hostVersion,
    fetchImpl: async (url, options) => {
      const headers = new Headers(options.headers);
      assert.equal(headers.get('Authorization'), null);
      return String(url).includes('catalog.json') ? Response.json({ schemaVersion: 1, releases: [item] }) : new Response(updateArtifact);
    },
  });
  const guizang = {
    packageKey: 'muster/guizang-design', publisherId: 'muster', extensionId: 'guizang-design', name: '歸藏设计', version: '0.1.1',
    packageUrl: 'https://api.github.com/repos/zhanghexie/muster-extension-guizang-design/contents/releases/0.1.1.json?ref=53d8bc8e1663257b14f10c69005707a163991811',
    fingerprint: 'package-extension:913c419939de04554f40e13f3acc8691b989be545f07de4d1d6dfdb069149da4',
    sha256: 'e0ce876ff099675c1aef711de773786965e2ed5ed1da64d1968862cb8b12e59f',
  };
  const [legacyIcon] = await githubCenter(guizang).list();
  assert.equal(legacyIcon.installed, false);
  assert.equal(legacyIcon.icon, 'builtin-extension:design-tools');
  const futureRelease = { ...guizang, version: '0.1.2', fingerprint: `package-extension:${'b'.repeat(64)}`,
    packageUrl: guizang.packageUrl.replace('/0.1.1.json', '/0.1.2.json'), sha256: 'b'.repeat(64) };
  assert.equal((await githubCenter(futureRelease).list())[0].icon, undefined, 'a different release uses its own icon metadata');
  assert.equal((await githubCenter({ ...futureRelease, icon: '🎨' }).list())[0].icon, '🎨');
  assert.equal((await githubCenter({ ...futureRelease, icon: 'https://example.test/custom.svg' }).list())[0].icon, undefined, 'an unsupported icon leaves the release visible');
  assert.equal((await githubCenter({ ...updateItem, icon: '🎨' }).list())[0].icon, 'builtin-extension:daily-report', 'the installed icon describes the current local copy');
  const unavailable = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, remoteCatalog, {
    catalogUrl: 'https://api.github.com/repos/private-owner/private-index/contents/catalog.json', token: '',
    fetchImpl: async () => new Response(null, { status: 404 }),
  });
  await assert.rejects(unavailable.list(), /MUSTER_EXTENSION_CENTER_GITHUB_TOKEN/);
  await assert.rejects(githubCenter(updateItem, '0.1.33').install(updateItem.packageKey), /requires Muster 0.1.34/);
  await assert.rejects(githubCenter({ ...updateItem, previousFingerprints: [] }).install(updateItem.packageKey), /local extension with the same ID/);
  const wrongOwner = githubCenter({ ...updateItem, packageUrl: updateItem.packageUrl.replace('/zhanghexie/', '/other-owner/') });
  const fallback = await wrongOwner.listCatalog();
  assert.equal(fallback.source, 'bundled', 'failed first GitHub read reports the bundled source');
  assert.equal(fallback.releases[0].packageUrl, undefined, 'GitHub cross-owner release is rejected before any download');
  const updater = githubCenter(updateItem);
  assert.equal((await updater.list())[0].category, 'productivity');
  assert.equal((await githubCenter({ ...updateItem, category: 'unknown-category' }).list())[0].category, undefined);
  await assert.rejects(githubCenter({ ...updateItem, sha256: 'b'.repeat(64) }).install(updateItem.packageKey), /SHA-256 does not match/);
  publicRequests.length = 0;
  const updated = await anonymous.install('muster/daily-report');
  assert.equal(updated.updated, true);
  assert.deepEqual(publicRequests, [{ url: publicPackageUrl, authorization: null, redirect: 'error' }]);
  await remoteCatalog.syncGlobal();
  assert.equal((await updater.list())[0].installedVersion, '99.0.0');
  assert.equal((await updater.install(updateItem.packageKey)).skipped, true);
  const subject = { scope: 'global', extensionId: updateItem.extensionId, directory: remoteLayout.global(updateItem.extensionId).directory, fingerprint: updateItem.fingerprint };
  assert.equal(updater.isVerifiedRelease(subject), true);
  assert.equal(updater.isVerifiedRelease({ ...subject, scope: 'project' }), false);
  assert.equal(updater.isVerifiedRelease({ ...subject, directory: path.join(temp, 'other') }), false);
  assert.equal(githubCenter(updateItem, '0.1.33').isVerifiedRelease(subject), false);
  const restoredCatalog = new ExtensionPackageCatalog({ layout: remoteLayout });
  assert.equal(restoredCatalog.get('global', subject.extensionId).downloaded, true);
  const offlineCenter = new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, restoredCatalog, {
    catalogUrl: DEFAULT_EXTENSION_CENTER_URL, hostVersion: '0.1.34', fetchImpl: () => { throw new Error('must not use network'); },
  });
  const trust = new ExtensionDevelopmentTrustStore(remoteRoot, offlineCenter);
  assert.equal(await trust.ensureCanRun(subject), true, 'a verified official install survives restart offline');
  assert.equal(trust.isTrusted(subject), false, 'official release does not grant development-directory trust');
  await fs.promises.writeFile(path.join(subject.directory, 'local-edit.txt'), 'modified');
  const edited = await restoredCatalog.discover({ scope: 'global', extensionId: subject.extensionId });
  await restoredCatalog.syncGlobal();
  assert.equal(await trust.ensureCanRun({ ...subject, fingerprint: edited.fingerprint }), false);
  assert.equal(restoredCatalog.get('global', subject.extensionId).officialRelease, undefined);
  assert.equal(restoredCatalog.get('global', subject.extensionId).downloaded, undefined);

  const legacyId = 'legacy-news';
  const legacyDirectory = remoteLayout.global(legacyId).directory;
  await fs.promises.cp(source.descriptor.directory, legacyDirectory, { recursive: true });
  await fs.promises.writeFile(path.join(legacyDirectory, 'extension.json'), JSON.stringify({ ...source.manifest, id: legacyId }));
  const legacy = await restoredCatalog.discover({ scope: 'global', extensionId: legacyId });
  await restoredCatalog.register(legacy);
  const legacySubject = { scope: 'global', extensionId: legacyId, directory: legacyDirectory, fingerprint: legacy.fingerprint };
  const legacyRelease = {
    ...updateItem, extensionId: legacyId, packageKey: `muster/${legacyId}`, fingerprint: legacy.fingerprint,
    version: legacy.manifest.version, packageUrl: updateItem.packageUrl.replace('muster-extension-daily-report', `muster-extension-${legacyId}`).replace('/99.0.0.json', `/${legacy.manifest.version}.json`),
  };
  const recognitionCenter = (catalogUrl, item) => new ExtensionCenterService(remoteRoot, remoteLayout.globalRoot, restoredCatalog, {
    catalogUrl, hostVersion: '0.1.34', fetchImpl: async () => Response.json({ schemaVersion: 1, releases: [item] }),
  });
  const custom = recognitionCenter('https://api.github.com/repos/zhanghexie/other-catalog/contents/catalog.json?ref=main', legacyRelease);
  assert.equal(await custom.verifyInstalledRelease(legacySubject), false, 'a custom index cannot authorize execution');
  const compatibleOfficial = recognitionCenter('https://api.github.com/repos/zhanghexie/muster-extension-index/contents/catalog.json?ref=main', legacyRelease);
  assert.equal(await compatibleOfficial.verifyInstalledRelease(legacySubject), true, 'the previous exact default API URL retains official provenance');
  const mutable = recognitionCenter(DEFAULT_EXTENSION_CENTER_URL, { ...legacyRelease, packageUrl: legacyRelease.packageUrl.replace('a'.repeat(40), 'main') });
  assert.equal(await mutable.verifyInstalledRelease(legacySubject), false, 'a branch reference cannot authorize execution');
  const official = recognitionCenter(DEFAULT_EXTENSION_CENTER_URL, legacyRelease);
  assert.equal(await official.verifyInstalledRelease(legacySubject), true, 'an exact installed official release can acquire provenance retroactively');
  assert.equal(official.isVerifiedRelease(legacySubject), true);
  const legacyWithMcp = { ...legacy.manifest, agent: { ...legacy.manifest.agent, mcp: ['fixture-mcp.mjs'] }, permissions: [...legacy.manifest.permissions, 'agent.mcp'] };
  await fs.promises.writeFile(path.join(legacyDirectory, 'extension.json'), JSON.stringify(legacyWithMcp));
  await fs.promises.writeFile(path.join(legacyDirectory, 'fixture-mcp.mjs'), 'export default {};');
  const mcpPackage = await restoredCatalog.discover({ scope: 'global', extensionId: legacyId });
  await restoredCatalog.register(mcpPackage);
  const mcpCenter = recognitionCenter(DEFAULT_EXTENSION_CENTER_URL, { ...legacyRelease, fingerprint: mcpPackage.fingerprint });
  assert.equal(await mcpCenter.verifyInstalledRelease({ ...legacySubject, fingerprint: mcpPackage.fingerprint }), false, 'release verification does not replace MCP consent');
  const { zipSync } = await import('fflate');
  const zipEntries = Object.fromEntries([
    ...snapshot.directories.map(directory => [`${directory}/`, new Uint8Array()]),
    ...snapshot.files.map(file => [file.path, new Uint8Array(file.bytes)])
  ]);
  const zipArtifact = Buffer.from(zipSync(zipEntries));
  const zipRoot = path.join(temp, 'zip-profile');
  const zipLayout = new ExtensionSourceLayout({ userData: zipRoot, globalRoot: path.join(zipRoot, 'extensions', 'global') });
  const zipCatalog = new ExtensionPackageCatalog({ layout: zipLayout });
  const zipCenter = new ExtensionCenterService(zipRoot, zipLayout.globalRoot, zipCatalog, { catalogUrl: 'https://gitlab.example.test/zip-catalog.json', fetchImpl: async url => new Response(url.endsWith('zip-catalog.json') ? JSON.stringify({ schemaVersion: 1, releases: [{ packageKey: 'muster/daily-report', publisherId: 'muster', extensionId: 'daily-report', name: source.manifest.name, version: source.manifest.version, fingerprint: source.fingerprint, packageUrl: 'https://gitlab.example.test/packages/daily-report.zip', sha256: createHash('sha256').update(zipArtifact).digest('hex') }] }) : zipArtifact, { status: 200 }) });
  const zipInstalled = await zipCenter.install('muster/daily-report');
  assert.equal(zipInstalled.installed, true);
  assert.equal(fs.existsSync(zipLayout.global('daily-report').directory), true);
  console.log('extensions-center: ok');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
