// Keep React Native's test fetch. Expo's lazy native fetch can first load during Jest teardown.
process.env.EXPO_PUBLIC_USE_RN_FETCH = '1';
process.argv.splice(2, 0, '--runInBand');
await import('jest/bin/jest');
