import type { ExpoConfig } from 'expo/config';

const applicationId = 'com.muster.mobile';
const icon = '../../build/icon.png';
const cameraPermission = '允许 Muster 扫描配对二维码，或拍摄要发送到已配对电脑的照片。';
const localRanges = ['127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '100.64.0.0/10', '::1'];

const config: ExpoConfig = {
  name: 'Muster',
  slug: 'muster-mobile',
  version: '0.1.0',
  platforms: ['ios', 'android'],
  scheme: 'muster-mobile',
  icon,
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  primaryColor: '#171717',
  ios: {
    bundleIdentifier: applicationId,
    supportsTablet: true,
    infoPlist: {
      NSLocalNetworkUsageDescription: '允许 Muster 连接同一局域网里的电脑，查看会话、回复和处理审批。',
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
        NSExceptionDomains: Object.fromEntries(localRanges.map((range) => [range, { NSExceptionAllowsInsecureHTTPLoads: true }]))
      }
    }
  },
  android: {
    package: applicationId,
    blockedPermissions: ['android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
    adaptiveIcon: { foregroundImage: icon, backgroundColor: '#F6F6F6' }
  },
  plugins: [
    '@config-plugins/react-native-webrtc',
    'expo-secure-store',
    ['expo-image-picker', {
      photosPermission: '允许 Muster 从相册选择图片并发送到已配对的电脑。',
      cameraPermission,
      microphonePermission: false
    }],
    ['expo-camera', { cameraPermission, recordAudioAndroid: false }],
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    ['expo-splash-screen', { image: icon, imageWidth: 112, backgroundColor: '#F6F6F6', dark: { backgroundColor: '#141414' } }]
  ]
};

export default config;
