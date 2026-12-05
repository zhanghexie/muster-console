import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { Platform, StyleSheet, type NativeSyntheticEvent, type ViewProps } from 'react-native';

const MODULE = 'MusterAndroidPredictiveBack';

export type AndroidPredictiveBackEvent =
  | { type: 'start' | 'progress'; progress: number; edge: 'left' | 'right' | 'none' }
  | { type: 'cancel' }
  | { type: 'invoke' };

type NativeBackProps = ViewProps & {
  enabled: boolean;
  onPredictiveBack: (event: NativeSyntheticEvent<AndroidPredictiveBackEvent>) => void;
};

function optionalPredictiveBackView() {
  if (!(Platform.OS === 'android' && Number(Platform.Version) >= 34)) return undefined;
  try {
    return requireOptionalNativeModule(MODULE) ? requireNativeView<NativeBackProps>(MODULE) : undefined;
  } catch {
    return undefined;
  }
}

const NativeBack = optionalPredictiveBackView();

export function isAndroidPredictiveBackAvailable(): boolean {
  return !!NativeBack;
}

export function AndroidPredictiveBack({ enabled, onBack }: { enabled: boolean; onBack: (event: AndroidPredictiveBackEvent) => void }) {
  return NativeBack ? <NativeBack enabled={enabled} onPredictiveBack={({ nativeEvent }) => onBack(nativeEvent)}
    style={styles.hidden} collapsable={false} pointerEvents="none" importantForAccessibility="no-hide-descendants" /> : null;
}

const styles = StyleSheet.create({ hidden: { position: 'absolute', width: 0, height: 0 } });
