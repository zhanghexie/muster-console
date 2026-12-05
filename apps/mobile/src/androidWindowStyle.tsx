import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { Platform, StyleSheet, type ViewProps } from 'react-native';

const MODULE = 'MusterAndroidWindowStyle';
const NativeWindowStyle = Platform.OS === 'android' && requireOptionalNativeModule(MODULE)
  ? requireNativeView<ViewProps & { dark: boolean }>(MODULE) : undefined;

export function AndroidWindowStyle({ dark }: { dark: boolean }) {
  return NativeWindowStyle ? <NativeWindowStyle dark={dark} style={styles.hidden} collapsable={false}
    pointerEvents="none" importantForAccessibility="no-hide-descendants" /> : null;
}

const styles = StyleSheet.create({ hidden: { position: 'absolute', width: 0, height: 0 } });
