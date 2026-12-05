import assert from 'node:assert/strict';
import { lstat } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { githubReleaseApi } from './github-release-api.mjs';
import { hashFile } from './release-file-hash.mjs';

const {
  GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GH_TOKEN: token,
  SOURCE_COMMIT: commit, ANDROID_RELEASE_TAG: tag, MUSTER_MOBILE_VERSION_NAME: version,
  VERIFIED_APK_SHA256: expectedDigest
} = process.env;
assert.equal(repository, 'zhanghexie/muster-console');
assert.ok(token && /^\d+$/.test(runId));
assert.match(commit, /^[a-f0-9]{40}$/);
assert.match(version, /^\d+\.\d+\.\d+-beta\.\d+$/);
assert.equal(tag, 'android-v' + version);
assert.match(expectedDigest, /^[a-f0-9]{64}$/);

const absolute = resolve(process.argv[2]);
const name = basename(absolute);
assert.equal(name, 'Muster-Android-' + version + '.apk');
const file = await lstat(absolute);
assert.ok(file.isFile() && file.size > 0);
const sha256 = await hashFile(absolute, 'sha256', 'hex');
assert.equal(sha256, expectedDigest, 'The APK has changed since signature verification.');
const asset = { absolute, name, bytes: file.size, sha256 };

const title = 'Muster Android ' + version;
const notes = [
  '## 下载和安装',
  '',
  '- 下载 APK 后在 Android 上打开，按系统提示确认安装。本次通过 GitHub 手动安装。',
  '- 如果装过使用开发签名的预览包，Android 会要求先移除旧包，再安装此版本并重新配对。',
  '',
  '## 连接桌面',
  '',
  '- 搭配 [Muster Console v0.1.36-beta.6](https://github.com/zhanghexie/muster-console/releases/tag/v0.1.36-beta.6)。在桌面「设置 → 远程访问 → Muster 手机 App」生成配对码。',
  '- 在手机「工作区 → 添加设备」扫码。可连接多台电脑，查看最近对话、工作区和全局看板，回复消息、发送附件及处理审批。',
  '',
  'APK SHA-256 · ' + sha256,
  '',
  '<!-- muster-android-release ' + runId + ' ' + commit + ' -->'
].join('\n');

const github = githubReleaseApi(repository, token);
const [publishedTagCommit, allReleases] = await Promise.all([github.tagCommit(tag), github.releases()]);
assert.ok(!publishedTagCommit || publishedTagCommit === commit, 'The release tag already points to a different commit.');
const matches = allReleases.filter(release => release.tag_name === tag);
assert.ok(matches.length <= 1, 'More than one release already uses this tag.');
const release = matches[0] ?? await github.draft({
  tag_name: tag, target_commitish: commit, name: title, body: notes, draft: true, prerelease: true
});
assert.equal(release.tag_name, tag);
assert.equal(release.body, notes, 'This tag belongs to another publication.');
assert.equal(release.prerelease, true);
assert.equal(release.target_commitish, commit);

const existingAssets = await github.assets(release.id);
assert.ok(existingAssets.length <= 1 && existingAssets.every(item => item.name === name), 'The release contains unexpected assets.');
const existingAsset = existingAssets[0];
if (release.draft && (!existingAsset || existingAsset.state === 'starter')) {
  if (existingAsset) await github.deleteStarter(existingAsset.id);
  await github.upload(release.id, asset);
}
const uploadedAssets = await github.assets(release.id);
assert.equal(uploadedAssets.length, 1);
const [apk] = uploadedAssets;
assert.equal(apk.name, name);
assert.equal(apk.state, 'uploaded');
assert.equal(apk.size, asset.bytes);
assert.equal(apk.digest, 'sha256:' + asset.sha256);
if (!publishedTagCommit) {
  assert.ok(release.draft, 'A published release is missing its tag.');
  await github.createTag(tag, commit);
}
assert.equal(await github.tagCommit(tag), commit, 'The APK release tag must identify the built commit.');

const published = release.draft ? await github.publish(release.id, {
  draft: false, prerelease: true, make_latest: 'false'
}) : release;
assert.equal(published.draft, false);
assert.equal(published.prerelease, true);
assert.equal(published.tag_name, tag);
assert.equal(published.body, notes);
console.log(published.html_url);
