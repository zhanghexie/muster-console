import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DetailHeader, Glyph, Notice, type IconName } from './Primitives';
import { layout, useMobileAppearance, type MobileAppearance, type MobileColors } from './theme';

const appearances = [
  { mode: 'system', name: '跟随系统', icon: 'phone-portrait-outline' },
  { mode: 'light', name: '浅色', icon: 'sunny-outline' },
  { mode: 'dark', name: '深色', icon: 'moon-outline' },
] as const satisfies readonly { mode: MobileAppearance; name: string; icon: IconName }[];

export function SettingsScreen({ colors, close, leading, children }: {
  colors: MobileColors; close: () => void; leading?: ReactNode; children?: ReactNode;
}) {
  const appearance = useMobileAppearance();
  return (
    <View testID="mobile-settings" style={[layout.fill, { backgroundColor: colors.surface }]}>
      <DetailHeader title="设置" close={close} colors={colors} />
      <ScrollView style={layout.fill} contentContainerStyle={styles.content} overScrollMode="never" bounces={false}>
        {leading}
        <View style={styles.section}>
          <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>外观</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="外观" style={[styles.group, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
            {appearances.map(({ mode, name, icon }, index) => {
              const selected = appearance.mode === mode;
              return (
                <Pressable key={mode} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: appearance.saving }}
                  disabled={appearance.saving} onPress={() => appearance.select(mode)}
                  style={({ pressed }) => [styles.option, index > 0 && styles.rule, {
                    backgroundColor: pressed ? colors.pressed : colors.page, borderColor: colors.line,
                  }]}>
                  <Glyph name={icon} size={20} color={colors.secondary} />
                  <Text style={[styles.label, { color: colors.text }]}>{name}</Text>
                  {selected ? <Glyph name="checkmark-circle" size={20} color={colors.accent} /> : null}
                </Pressable>
              );
            })}
          </View>
          {appearance.error ? <Notice text={appearance.error} colors={colors} error /> : null}
        </View>
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 19, paddingTop: 19, paddingBottom: 24, gap: 22 },
  section: { gap: 9 },
  heading: { fontSize: 17, fontWeight: '700', lineHeight: 23 },
  group: { borderRadius: 18, overflow: 'hidden' },
  option: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 11, paddingHorizontal: 13, paddingVertical: 10 },
  rule: { borderTopWidth: StyleSheet.hairlineWidth },
  label: { flex: 1, fontSize: 15, lineHeight: 21, fontWeight: '600' },
});
