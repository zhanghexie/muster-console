import type { ExpoConfig } from 'expo/config';

const applicationId = 'com.muster.mobile';
const icon = '../../build/icon.png';
const androidReleaseUrl = process.env.MUSTER_ANDROID_UPDATE_URL?.trim() ?? '';
const androidBetaReleaseUrl = process.env.MUSTER_ANDROID_BETA_UPDATE_URL?.trim() ?? '';
const githubUpdateRepository = process.env.MUSTER_ANDROID_UPDATE_GITHUB_REPOSITORY?.trim() ?? '';
const androidVersion = process.env.MUSTER_ANDROID_VERSION_CODE?.trim() ?? '1';
const versionCode = Number(androidVersion);
const versionName = process.env.MUSTER_MOBILE_VERSION_NAME?.trim() ?? '0.1.0';

if (!/^[1-9]\d{0,9}$/.test(androidVersion) || versionCode > 2_100_000_000) {
  throw new Error('MUSTER_ANDROID_VERSION_CODE must be a positive Android version code.');
}

if (versionName.length > 64 || !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9][A-Za-z0-9.-]{0,31})?$/.test(versionName)) {
  throw new Error('MUSTER_MOBILE_VERSION_NAME must be a valid app release version.');
}

function validateAndroidUpdateUrl(value: string, variable: string) {
  if (!value) return undefined;
  const url = new URL(value);
  if (value.length > 512 || url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      url.search || url.hash || !url.pathname.endsWith('.jws')) {
    throw new Error(`${variable} must be an HTTPS release manifest URL ending in .jws.`);
  }
  return url;
}
const stableUpdateUrl = validateAndroidUpdateUrl(androidReleaseUrl, 'MUSTER_ANDROID_UPDATE_URL');
const betaUpdateUrl = validateAndroidUpdateUrl(androidBetaReleaseUrl, 'MUSTER_ANDROID_BETA_UPDATE_URL');
if (betaUpdateUrl && (!stableUpdateUrl || betaUpdateUrl.origin !== stableUpdateUrl.origin || betaUpdateUrl.href === stableUpdateUrl.href)) {
  throw new Error('The stable and Beta Android update manifests must have distinct URLs on the same HTTPS origin.');
}
if (githubUpdateRepository && (!/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(githubUpdateRepository) ||
    stableUpdateUrl || betaUpdateUrl)) {
  throw new Error('Set one Android update source. The GitHub repository must be in owner/repository form.');
}
const englishPermissions = {
  NSCameraUsageDescription: 'Muster uses the camera to scan pairing codes or take photos to send to your paired computer.',
  NSPhotoLibraryUsageDescription: 'Choose photos to send to your paired computer.',
  NSLocalNetworkUsageDescription: 'Connect to computers on your local network to read chats, send replies, and review requests.',
};
const chinesePermissions = {
  NSCameraUsageDescription: '允许 Muster 扫描配对二维码，或拍摄要发送到已配对电脑的照片。',
  NSPhotoLibraryUsageDescription: '允许 Muster 从相册选择图片并发送到已配对的电脑。',
  NSLocalNetworkUsageDescription: '允许 Muster 连接同一局域网里的电脑，查看会话、回复和处理审批。',
};
const localRanges = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '::1'];

const config: ExpoConfig = {
  name: 'Muster',
  slug: 'muster-mobile',
  version: versionName,
  platforms: ['ios', 'android'],
  scheme: 'muster-mobile',
  icon,
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  primaryColor: '#171717',
  locales: { en: { ios: englishPermissions }, 'zh-Hans': { ios: chinesePermissions } },
  ios: {
    bundleIdentifier: applicationId,
    supportsTablet: true,
    infoPlist: {
      ...englishPermissions,
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
        NSExceptionDomains: Object.fromEntries(localRanges.map((range) => [range, { NSExceptionAllowsInsecureHTTPLoads: true }]))
      }
    }
  },
  android: {
    package: applicationId,
    versionCode,
    predictiveBackGestureEnabled: true,
    intentFilters: ['SEND', 'SEND_MULTIPLE'].map(action => ({
      action, category: ['DEFAULT'], data: [{ mimeType: '*/*' }]
    })),
    blockedPermissions: ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
    adaptiveIcon: { foregroundImage: './assets/android-icon-foreground.png', backgroundColor: '#101010' }
  },
  plugins: [
    '@config-plugins/react-native-webrtc',
    'expo-secure-store',
    ['expo-sharing', { ios: { enabled: true, appGroupId: `group.${applicationId}`,
      activationRule: { supportsText: true, supportsWebUrlWithMaxCount: 1, supportsImageWithMaxCount: 8,
        supportsFileWithMaxCount: 8, supportsMovieWithMaxCount: 8 } } }],
    './plugins/withMusterShare',
    ['expo-image-picker', {
      photosPermission: englishPermissions.NSPhotoLibraryUsageDescription,
      cameraPermission: englishPermissions.NSCameraUsageDescription,
      microphonePermission: false
    }],
    ['expo-camera', { cameraPermission: englishPermissions.NSCameraUsageDescription, recordAudioAndroid: false }],
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['./plugins/withAndroidUpdater', { releaseUrl: androidReleaseUrl, betaReleaseUrl: androidBetaReleaseUrl, githubUpdateRepository }],
    ['expo-splash-screen', { image: icon, imageWidth: 112, backgroundColor: '#F6F6F6', dark: { backgroundColor: '#141414' } }]
  ]
};

export default config;
