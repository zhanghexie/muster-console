import type { RefObject } from 'react';
import { BlurTargetView, BlurView } from 'expo-blur';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';
import { frostedMaterial, type MobileColors } from './theme';

type BackdropRef = RefObject<View | null>;

function androidHardwareBlur() {
  return Platform.OS === 'android' && Number(Platform.Version) >= 31;
}

export function supportsFrostedBlur() {
  return androidHardwareBlur() || Platform.OS === 'ios';
}

export function FrostedBackdrop({ ref, ...props }: ViewProps & { ref?: BackdropRef }) {
  return androidHardwareBlur() ? <BlurTargetView ref={ref} {...props} /> : <View ref={ref} {...props} />;
}

export function FrostedSurface({ backdrop, colors, radius, blurSuspended = false }: {
  backdrop: BackdropRef; colors: MobileColors; radius: number; blurSuspended?: boolean;
}) {
  const android = androidHardwareBlur();
  const canBlur = supportsFrostedBlur();
  const material = frostedMaterial(colors);
  return (
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={[styles.surface, { borderRadius: radius }]}>
      {canBlur && !blurSuspended ? <BlurView blurTarget={android ? backdrop : undefined} blurMethod={android ? 'dimezisBlurViewSdk31Plus' : undefined}
        blurReductionFactor={2} intensity={android ? 24 : 36} tint={material.tint} style={StyleSheet.absoluteFill} /> : null}
      <View style={[StyleSheet.absoluteFill, { backgroundColor: canBlur ? material.fill : material.fallback }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
});
