import Ionicons from '@expo/vector-icons/Ionicons';
import { useState, type ComponentProps, type ReactNode } from 'react';
import { Alert, Clipboard, Image, Pressable, StyleSheet, Text, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from 'react-native';
import type { MobilePhase, MobilePlatform } from '@muster/mobile-protocol';
import { t } from '../i18n';
import type { MobileDevice } from '../model';
import { layout, type MobileColors } from './theme';

export type IconName = ComponentProps<typeof Ionicons>['name'];
type Tone = 'plain' | 'active' | 'attention';

export function toneColors(colors: MobileColors, tone: Tone) {
  const palettes = {
    plain: { text: colors.secondary, fill: colors.raised },
    active: { text: colors.text, fill: colors.tint },
    attention: { text: colors.onAction, fill: colors.action },
  };
  return palettes[tone];
}

export const phasePresentation = {
  needs_you: { label: '需要你', tone: 'attention', icon: 'alert-circle-outline' },
  working: { label: '进行中', tone: 'active', icon: 'pulse-outline' },
  error: { label: '失败', tone: 'attention', icon: 'warning-outline' },
  done: { label: '已完成', tone: 'active', icon: 'checkmark-circle-outline' },
  idle: { label: '空闲', tone: 'plain', icon: 'time-outline' },
} as const satisfies Record<MobilePhase, { label: string; tone: Tone; icon: IconName }>;

export const connectionPresentation = {
  online: { label: '在线', tone: 'active' },
  connecting: { label: '连接中', tone: 'plain' },
  offline: { label: '离线', tone: 'plain' },
  revoked: { label: '需重新配对', tone: 'attention' },
} as const satisfies Record<MobileDevice['state'], { label: string; tone: Tone }>;

export const platforms = {
  darwin: 'macOS',
  win32: 'Windows',
  linux: 'Linux',
} satisfies Record<MobilePlatform, string>;

export function Glyph({ name, size = 20, color }: { name: IconName; size?: number; color: string }) {
  return <Ionicons accessible={false} importantForAccessibility="no" name={name} size={size} color={color} />;
}

export function Pill({ label, tone, colors }: { label: string; tone: Tone; colors: MobileColors }) {
  const palette = toneColors(colors, tone);
  return (
    <View style={[styles.pill, { backgroundColor: palette.fill }]}>
      <View style={[styles.dot, { backgroundColor: palette.text }]} />
      <Text style={[styles.pillText, { color: palette.text }]}>{label}</Text>
    </View>
  );
}

export function Identity({ title, glyph, kind, colors, source }: { title: string; glyph?: string; kind?: 'worker' | 'agent' | 'device'; colors: MobileColors; source?: ImageSourcePropType }) {
  const emoji = glyph && glyph.length <= 12 && /\p{Extended_Pictographic}/u.test(glyph) ? glyph : undefined;
  const first = title.trim().match(/[\p{L}\p{N}]/u)?.[0].toLocaleUpperCase();
  const asset = kind === 'worker' ? 'terminal-outline' : kind === 'device' ? 'desktop-outline' : 'hardware-chip-outline';
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.identity, { backgroundColor: kind === 'device' ? colors.raised : colors.tint }]}>
      {source ? <Image testID="workspace-avatar" source={source} resizeMode="contain" style={styles.identityImage} /> : emoji || (kind === 'agent' && first)
        ? <Text allowFontScaling={false} style={[styles.identityText, { color: colors.accent }]}>{emoji ?? first}</Text>
        : <Glyph name={asset} color={kind === 'device' ? colors.secondary : colors.accent} size={20} />}
    </View>
  );
}

export function Button({ label, testID, icon, onPress, colors, kind = 'primary', disabled, busy, style }: {
  label: string;
  testID?: string;
  icon?: IconName;
  onPress: () => void;
  colors: MobileColors;
  kind?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  busy?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const textColor = disabled ? colors.disabled : kind === 'primary' ? colors.onAction : colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy, busy }}
      testID={testID}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [styles.button, {
        borderColor: kind === 'danger' ? colors.accent : kind === 'secondary' ? colors.line : 'transparent',
        backgroundColor: disabled ? colors.raised : kind === 'primary' ? colors.action : pressed ? colors.pressed : colors.page,
        opacity: pressed && kind !== 'secondary' ? 0.86 : 1,
      }, style]}
    >
      {icon ? <Glyph name={icon} color={textColor} size={18} /> : null}
      <Text style={[styles.buttonText, { color: textColor }]}>{label}</Text>
    </Pressable>
  );
}

export function IconButton({ label, icon, onPress, colors, testID, flat }: {
  label: string; icon: IconName; onPress: () => void; colors: MobileColors; testID?: string; flat?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} testID={testID}
      style={({ pressed }) => [styles.iconButton, !flat && layout.hairline, { borderColor: colors.line,
        backgroundColor: pressed ? colors.pressed : flat ? 'transparent' : colors.page }]}>
      <Glyph name={icon} color={colors.text} size={23} />
    </Pressable>
  );
}

export function CopyButton({ value, label, colors }: { value: string; label: string; colors: MobileColors }) {
  const [copied, setCopied] = useState<string>();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={copied === value ? t('已复制') : label} onPress={() => {
      try { Clipboard.setString(value); setCopied(value); }
      catch { Alert.alert(t('无法复制'), t('请稍后重试。')); }
    }} style={({ pressed }) => [styles.copy, { backgroundColor: pressed ? colors.pressed : 'transparent' }]}>
      <Glyph name={copied === value ? 'checkmark' : 'copy-outline'} size={17} color={colors.secondary} />
    </Pressable>
  );
}

export function PageHeading({ title, detail, colors, action }: { title: string; detail?: string; colors: MobileColors; action?: ReactNode }) {
  return (
    <View style={styles.pageHeading}>
      <View style={styles.headingText}>
        <Text accessibilityRole="header" style={[styles.pageTitle, { color: colors.text }]}>{title}</Text>
        {detail ? <Text style={[styles.pageDetail, { color: colors.muted }]}>{detail}</Text> : null}
      </View>
      {action}
    </View>
  );
}

export function DetailHeader({ title, detail, colors, close, action }: { title: string; detail?: string; colors: MobileColors; close: () => void; action?: ReactNode }) {
  return (
    <View style={[styles.detailHeader, { borderColor: colors.line }]}>
      <IconButton colors={colors} label={t('返回')} icon="chevron-back" onPress={close} testID="detail-back" flat />
      <View style={styles.headingText}>
        <Text accessibilityRole="header" numberOfLines={2} style={[styles.detailTitle, { color: colors.text }]}>{title}</Text>
        {detail ? <Text numberOfLines={2} style={[styles.detailText, { color: colors.muted }]}>{detail}</Text> : null}
      </View>
      {action}
    </View>
  );
}

export function EmptyState({ colors, icon, title, detail, action }: { colors: MobileColors; icon: IconName; title: string; detail?: string; action?: ReactNode }) {
  return (
    <View style={[styles.empty, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.tint }]}><Glyph name={icon} size={26} color={colors.accent} /></View>
      <Text style={[styles.emptyTitle, { color: colors.text }]}>{title}</Text>
      {detail ? <Text style={[styles.emptyMessage, { color: colors.muted }]}>{detail}</Text> : null}
      {action ? <View style={styles.emptyAction}>{action}</View> : null}
    </View>
  );
}

export function Notice({ text, colors, error = false }: { text: string; colors: MobileColors; error?: boolean }) {
  const palette = toneColors(colors, error ? 'active' : 'plain');
  return (
    <View accessibilityLiveRegion="polite" style={[styles.notice, { backgroundColor: palette.fill }]}>
      <Glyph color={palette.text} name={error ? 'alert-circle-outline' : 'information-circle-outline'} size={17} />
      <Text style={[styles.noticeText, { color: palette.text }]}>{text}</Text>
    </View>
  );
}

export function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

const styles = StyleSheet.create({
  identityImage: { width: 35, height: 35, borderRadius: 8 },
  pill: { minHeight: 25, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 16, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  pillText: { fontSize: 12, lineHeight: 16, fontWeight: '600' },
  identity: { width: 46, height: 46, borderRadius: 13, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  identityText: { fontSize: 20, fontWeight: '700', lineHeight: 26 },
  button: { minHeight: 46, paddingHorizontal: 15, paddingVertical: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, justifyContent: 'center', alignItems: 'center', flexDirection: 'row', gap: 7 },
  buttonText: { fontSize: 15, lineHeight: 20, fontWeight: '600', flexShrink: 1, textAlign: 'center' },
  iconButton: { width: 46, height: 46, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  copy: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  pageHeading: { flexDirection: 'row', gap: 12, alignItems: 'flex-end', paddingTop: 10, paddingBottom: 20 },
  headingText: { flex: 1, minWidth: 0, gap: 6 },
  pageTitle: { fontSize: 34, lineHeight: 42, fontWeight: '800', letterSpacing: -0.6 },
  pageDetail: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
  detailHeader: { paddingHorizontal: 12, paddingVertical: 8, gap: 7, flexDirection: 'row', alignItems: 'center', minHeight: 65, borderBottomWidth: StyleSheet.hairlineWidth },
  detailTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700' },
  detailText: { fontSize: 13, lineHeight: 16 },
  empty: { borderRadius: 24, paddingHorizontal: 22, paddingVertical: 30, alignItems: 'center', gap: 11 },
  emptyIcon: { width: 58, height: 58, alignItems: 'center', justifyContent: 'center', borderRadius: 19, marginBottom: 4 },
  emptyTitle: { fontSize: 19, lineHeight: 25, fontWeight: '700', textAlign: 'center' },
  emptyMessage: { fontSize: 14, lineHeight: 22, textAlign: 'center', maxWidth: 280 },
  emptyAction: { marginTop: 6 },
  notice: { flexDirection: 'row', gap: 7, alignItems: 'flex-start', borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9 },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 19 },
});
