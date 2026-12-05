const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.watchFolders = [
  ...config.watchFolders,
  path.resolve(__dirname, '../../packages/mobile-protocol'),
  path.resolve(__dirname, '../../src/shared'),
  path.resolve(__dirname, '../../src/renderer/src/assets/workspaces'),
];

module.exports = config;
