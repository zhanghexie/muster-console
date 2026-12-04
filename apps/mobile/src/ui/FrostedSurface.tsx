import type { RefObject } from 'react';
import { BlurTargetView, BlurView } from 'expo-blur';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { frostedMaterial, type MobileColors } from './theme';

type BackdropRef = RefObject<View | null>;

function androidHardwareBlur() {
  return Platform.OS === 'android' && Number(Platform.Version) >= 31;
}

export function FrostedBackdrop({ ref, ...props }: ViewProps & { ref?: BackdropRef }) {
  return androidHardwareBlur() ? <BlurTargetView ref={ref} {...props} /> : <View ref={ref} {...props} />;
}

export function FrostedSurface({ backdrop, colors, radius, testID }: {
  backdrop?: BackdropRef; colors: MobileColors; radius: number; testID?: string;
}) {
  const androidBlur = !!backdrop && androidHardwareBlur();
  const canBlur = androidBlur || Platform.OS === 'ios';
  const material = frostedMaterial(colors);
  const fill = canBlur ? material.fill : backdrop ? material.fallback : material.navigation;
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[styles.surface, { borderRadius: radius }]}>
      {canBlur ? <BlurView blurTarget={androidBlur ? backdrop : undefined} blurMethod={androidBlur ? 'dimezisBlurViewSdk31Plus' : undefined}
        blurReductionFactor={2} intensity={androidBlur ? 24 : 36} tint={material.tint} style={StyleSheet.absoluteFill} /> : null}
      <View testID={testID} style={[StyleSheet.absoluteFill, { backgroundColor: fill }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
});
