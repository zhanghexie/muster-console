const fs = require('node:fs');
const path = require('node:path');
const { withFinalizedMod } = require('expo/config-plugins');
const plist = require('@expo/plist').default;

// Use Expo's extension target and app group. Keep the extension independent
// from the host app and leave both the destination and sending to the user.
module.exports = config => withFinalizedMod(config, ['ios', mod => {
  const target = path.join(mod.modRequest.platformProjectRoot, 'expo-sharing-extension');
  const info = path.join(target, 'Info.plist');
  const contents = plist.parse(fs.readFileSync(info, 'utf8'));
  contents.CFBundleDisplayName = 'Muster';
  fs.writeFileSync(info, plist.build(contents));
  const controller = 'ShareIntoViewController.swift';
  fs.copyFileSync(path.join(__dirname, controller), path.join(target, controller));
  return mod;
}]);
