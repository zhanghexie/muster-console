const { withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');

const INSTALL_PERMISSION = 'android.permission.REQUEST_INSTALL_PACKAGES';
const RELEASE_URL = 'expo.modules.musterandroidupdater.RELEASE_URL';
const BETA_RELEASE_URL = 'expo.modules.musterandroidupdater.BETA_RELEASE_URL';
const GITHUB_UPDATE_REPOSITORY = 'expo.modules.musterandroidupdater.GITHUB_REPOSITORY';
const RECEIVER = 'expo.modules.musterandroidupdater.UpdateInstallReceiver';
const SIGNING = '// @muster:android-direct-signing';
const END_SIGNING = '// @muster:end-android-direct-signing';

function withAndroidUpdater(config, { releaseUrl, betaReleaseUrl, githubUpdateRepository }) {
  config = withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const application = manifest.application?.[0];
    if (!application) throw new Error('Android updater requires the app application manifest.');

    manifest['uses-permission'] = (manifest['uses-permission'] ?? []).filter(
      (item) => item.$['android:name'] !== INSTALL_PERMISSION,
    );
    application['meta-data'] = (application['meta-data'] ?? []).filter((item) =>
      ![RELEASE_URL, BETA_RELEASE_URL, GITHUB_UPDATE_REPOSITORY].includes(item.$['android:name']));
    application.receiver = (application.receiver ?? []).filter((item) => item.$['android:name'] !== RECEIVER);
    if (releaseUrl || githubUpdateRepository) {
      manifest['uses-permission'].push({ $: { 'android:name': INSTALL_PERMISSION } });
      if (releaseUrl) application['meta-data'].push({ $: { 'android:name': RELEASE_URL, 'android:value': releaseUrl } });
      if (githubUpdateRepository) application['meta-data'].push({
        $: { 'android:name': GITHUB_UPDATE_REPOSITORY, 'android:value': githubUpdateRepository }
      });
      if (betaReleaseUrl) application['meta-data'].push({ $: { 'android:name': BETA_RELEASE_URL, 'android:value': betaReleaseUrl } });
      application.receiver.push({ $: { 'android:name': RECEIVER, 'android:exported': 'false' } });
    } else {
      manifest.$['xmlns:tools'] ??= 'http://schemas.android.com/tools';
      manifest['uses-permission'].push({ $: { 'android:name': INSTALL_PERMISSION, 'tools:node': 'remove' } });
    }
    return mod;
  });

  return withAppBuildGradle(config, (mod) => {
    const contents = mod.modResults.contents.replace(
      /\n\/\/ @muster:android-direct-signing\n[\s\S]*?\n\/\/ @muster:end-android-direct-signing\n/g,
      '\n',
    );
    mod.modResults.contents = releaseUrl
      ? `${contents.trimEnd()}\n\n${SIGNING}\napply from: new File(rootDir.parentFile, 'scripts/android-direct-signing.gradle')\n${END_SIGNING}\n`
      : contents;
    return mod;
  });
}

module.exports = withAndroidUpdater;
