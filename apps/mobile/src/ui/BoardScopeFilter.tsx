import { useMemo } from 'react';
import { Animated, Modal, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import { getMobileLocale, t } from '../i18n';
import type { MobileDevice } from '../model';
import { useMobilePresence } from './motion';
import { Glyph, IconButton } from './Primitives';
import { layout, type MobileColors } from './theme';

type ScopeOption = { id: string; label: string; detail?: string };
type WorkspaceOption = ScopeOption & { deviceId: string; detail: string };
type ScopeOptions = { devices: ScopeOption[]; workspaces: WorkspaceOption[] };
type ScopeSection = { key: keyof BoardScope; title: string };

export type BoardScope = { deviceIds: readonly string[]; workspaceKeys: readonly string[] };
export const emptyBoardScope: BoardScope = { deviceIds: [], workspaceKeys: [] };

export function boardWorkspaceKey(deviceId: string, workspaceId: string): string {
  return JSON.stringify([deviceId, workspaceId]);
}

export function boardScopeOptions(devices: readonly MobileDevice[], locale = getMobileLocale()): ScopeOptions {
  const deviceOptions: ScopeOption[] = [];
  const workspaces = new Map<string, WorkspaceOption>();
  for (const device of devices) {
    if (device.state === 'revoked') continue;
    deviceOptions.push({ id: device.id, label: device.name });
    for (const group of [device.agents, device.conversations]) {
      for (const conversation of group) {
        const id = boardWorkspaceKey(device.id, conversation.workspaceId);
        if (!workspaces.has(id)) workspaces.set(id, {
          id, deviceId: device.id, label: conversation.workspaceName || conversation.workspaceId, detail: device.name,
        });
      }
    }
  }
  const compareOptions = (a: ScopeOption, b: ScopeOption) => a.label.localeCompare(b.label, locale)
    || (a.detail ?? '').localeCompare(b.detail ?? '', locale) || a.id.localeCompare(b.id);
  return { devices: deviceOptions.sort(compareOptions), workspaces: [...workspaces.values()].sort(compareOptions) };
}

function availableWorkspaces(options: ScopeOptions, deviceIds: readonly string[]): WorkspaceOption[] {
  if (!deviceIds.length) return options.workspaces;
  const selected = new Set(deviceIds);
  return options.workspaces.filter(option => selected.has(option.deviceId));
}

export function reconcileBoardScope(scope: BoardScope, options: ScopeOptions): BoardScope {
  if (!scope.deviceIds.length && !scope.workspaceKeys.length) return scope;
  const validDevices = new Set(options.devices.map(option => option.id));
  const deviceIds = scope.deviceIds.filter(id => validDevices.has(id));
  const validWorkspaces = new Set(availableWorkspaces(options, deviceIds).map(option => option.id));
  const workspaceKeys = scope.workspaceKeys.filter(id => validWorkspaces.has(id));
  return deviceIds.length === scope.deviceIds.length && workspaceKeys.length === scope.workspaceKeys.length
    ? scope : { deviceIds, workspaceKeys };
}

export function BoardScopeButton({ colors, count, open }: { colors: MobileColors; count: number; open: () => void }) {
  return <Pressable testID="board-scope-open" accessibilityRole="button" accessibilityLabel={count ? t('筛选设备和工作区，已选 {{n}} 项', { n: count }) : t('筛选设备和工作区')}
    onPress={open} style={({ pressed }) => [styles.trigger, layout.hairline, { borderColor: colors.line,
      backgroundColor: pressed ? colors.pressed : count ? colors.tint : colors.page }]}>
    <Glyph name="options-outline" size={18} color={colors.text} />
    <Text style={[styles.triggerText, { color: colors.text }]}>{count ? t('筛选 {{n}}', { n: count }) : t('筛选')}</Text>
  </Pressable>;
}

export function BoardScopeDialog({ open, dismiss, scope, choose, colors, options }: {
  open: boolean; dismiss: () => void; scope: BoardScope; choose: (scope: BoardScope) => void;
  options: ScopeOptions; colors: MobileColors;
}) {
  const { mounted, progress, offset } = useMobilePresence(open, { kind: 'menu', from: 10, appear: true });
  const workspaces = useMemo(() => availableWorkspaces(options, scope.deviceIds), [options, scope.deviceIds]);
  if (!mounted) return null;
  const sections = [
    { key: 'deviceIds', title: t('设备'), data: options.devices },
    { key: 'workspaceKeys', title: t('工作区'), data: workspaces },
  ] as const;
  const canReset = !!(scope.deviceIds.length || scope.workspaceKeys.length);
  return <Modal visible transparent animationType="none" onRequestClose={dismiss}>
    <Animated.View pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'} style={[styles.dialogFrame, { opacity: progress }]}>
      <Pressable testID="board-scope-backdrop" style={[StyleSheet.absoluteFill, styles.backdrop]} onPress={dismiss}
        accessible={false} importantForAccessibility="no" />
      <Animated.View testID="board-scope-dialog" accessibilityViewIsModal
        style={[styles.dialog, layout.hairline, layout.floating, {
          backgroundColor: colors.page, borderColor: colors.line, transform: [{ translateY: offset }],
        }]}>
        <View style={styles.dialogHeading}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{t('筛选看板')}</Text>
          {canReset ? <Pressable testID="board-scope-reset" accessibilityRole="button" accessibilityLabel={t('清除设备和工作区筛选')}
            onPress={() => choose(emptyBoardScope)} style={({ pressed }) => [styles.reset, { backgroundColor: pressed ? colors.pressed : colors.raised }]}>
            <Text style={[styles.triggerText, { color: colors.text }]}>{t('清除')}</Text>
          </Pressable> : null}
          <IconButton testID="board-scope-close" icon="close-outline" label={t('关闭筛选')} onPress={dismiss} colors={colors} flat />
        </View>
        <SectionList<ScopeOption, ScopeSection> sections={sections} style={styles.list} overScrollMode="never" bounces={false}
          stickySectionHeadersEnabled={false} keyExtractor={item => item.id}
          renderSectionHeader={({ section }) => <View style={styles.section}>
            <Text accessibilityRole="header" style={[styles.sectionLabel, { color: colors.secondary }]}>{section.title}</Text>
            {!section.data.length ? <Text style={[styles.detail, { color: colors.muted }]}>{section.key === 'workspaceKeys' ? t('没有可选工作区') : t('没有可选设备')}</Text> : null}
          </View>}
          renderItem={({ item, section }) => {
            const selected = scope[section.key];
            const checked = selected.includes(item.id);
            return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }}
              accessibilityLabel={item.detail ? [item.label, item.detail].join(t('，')) : item.label}
              onPress={() => choose({ ...scope, [section.key]: checked ? selected.filter(id => id !== item.id) : [...selected, item.id] })}
              style={({ pressed }) => [styles.option, { backgroundColor: pressed ? colors.pressed : checked ? colors.tint : colors.page }]}>
              <View style={styles.optionText}>
                <Text numberOfLines={1} style={[styles.optionLabel, { color: colors.text }]}>{item.label}</Text>
                {item.detail ? <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.detail, { color: colors.muted }]}>{item.detail}</Text> : null}
              </View>
              <Glyph name={checked ? 'checkmark-circle' : 'ellipse-outline'} size={21} color={checked ? colors.accent : colors.muted} />
            </Pressable>;
          }} />
      </Animated.View>
    </Animated.View>
  </Modal>;
}

const styles = StyleSheet.create({
  trigger: { flexDirection: 'row', minHeight: 44, alignItems: 'center', gap: 6, paddingHorizontal: 10, borderRadius: 14 },
  triggerText: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  dialogFrame: { flex: 1, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
  backdrop: { backgroundColor: '#00000055' },
  dialog: { width: '100%', maxWidth: 420, maxHeight: '82%', borderRadius: 24, padding: 12 },
  dialogHeading: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 6 },
  title: { flex: 1, fontSize: 20, lineHeight: 26, fontWeight: '700' },
  reset: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 13 },
  list: { flexGrow: 0, flexShrink: 1 },
  section: { gap: 4, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 6 },
  sectionLabel: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
  option: { minHeight: 46, paddingHorizontal: 9, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12 },
  optionText: { flex: 1, minWidth: 0, gap: 2 },
  optionLabel: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  detail: { fontSize: 12, lineHeight: 16 },
});
