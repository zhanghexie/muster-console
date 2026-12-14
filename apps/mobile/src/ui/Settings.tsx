import type { ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { t, type LanguageSetting } from '../i18n';
import { useLanguagePreference } from './language';
import { DetailHeader, Glyph, Notice, type IconName } from './Primitives';
import { layout, useMobileAppearance, type MobileAppearance, type MobileColors } from './theme';

type Option<T> = { value: T; name: string; icon?: IconName };

function PreferenceGroup<T extends string>({ title, choices, selected, saving, error, select, colors, prefix }: {
  title: string; choices: readonly Option<T>[]; selected: T; saving: boolean; error?: string;
  select: (value: T) => void; colors: MobileColors; prefix: string;
}) {
  return <View style={styles.section}>
    <Text accessibilityRole="header" style={[styles.heading, { color: colors.text }]}>{title}</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel={title}
      style={[styles.group, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
      {choices.map(({ value, name, icon }, index) => (
        <Pressable key={value} testID={`${prefix}-${value}`} accessibilityRole="radio"
          accessibilityState={{ checked: selected === value, disabled: saving }}
          disabled={saving} onPress={() => select(value)}
          style={({ pressed }) => [styles.option, index > 0 && styles.rule, {
            backgroundColor: pressed ? colors.pressed : colors.page, borderColor: colors.line,
          }]}>
          {icon ? <Glyph name={icon} size={20} color={colors.secondary} /> : null}
          <Text style={[styles.label, { color: colors.text }]}>{name}</Text>
          {selected === value ? <Glyph name="checkmark-circle" size={20} color={colors.accent} /> : null}
        </Pressable>
      ))}
    </View>
    {error ? <Notice text={error} colors={colors} error /> : null}
  </View>;
}

export function SettingsScreen({ colors, close, leading, children }: {
  colors: MobileColors; close: () => void; leading?: ReactNode; children?: ReactNode;
}) {
  const appearance = useMobileAppearance();
  const language = useLanguagePreference();
  return (
    <View testID="mobile-settings" style={[layout.fill, { backgroundColor: colors.surface }]}>
      <DetailHeader title={t('设置')} close={close} colors={colors} />
      <ScrollView style={layout.fill} contentContainerStyle={styles.content} overScrollMode="never" bounces={false}>
        {leading}
        <PreferenceGroup<MobileAppearance> prefix="appearance" title={t('外观')} colors={colors} selected={appearance.mode}
          saving={appearance.saving} select={appearance.select} error={appearance.error && t(appearance.error)} choices={[
            { value: 'system', name: t('跟随系统'), icon: 'phone-portrait-outline' },
            { value: 'light', name: t('浅色'), icon: 'sunny-outline' },
            { value: 'dark', name: t('深色'), icon: 'moon-outline' },
          ]} />
        <PreferenceGroup<LanguageSetting> prefix="language" title={t('语言')} colors={colors} selected={language.setting}
          saving={language.saving} select={language.select} error={language.error} choices={[
            { value: 'system', name: t('跟随系统语言') },
            { value: 'zh-CN', name: '简体中文' },
            { value: 'en', name: 'English' },
          ]} />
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
