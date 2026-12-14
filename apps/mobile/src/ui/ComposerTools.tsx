import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MobileModelOption } from '@muster/mobile-protocol';
import { t } from '../i18n';
import type { AttachmentSource } from '../attachments';
import { attachmentSizeLabel } from '../attachments';
import type { MobileDraftAttachment } from '../model';
import { Glyph, IconButton, Notice, type IconName } from './Primitives';
import { MotionPanel } from './motion';
import { layout, type MobileColors } from './theme';

export function ComposerAction({ label, icon, testID, colors, onPress, disabled, hint, expanded }: {
  label: string; icon: IconName; testID: string; colors: MobileColors; onPress: () => void;
  disabled?: boolean; hint?: string; expanded?: boolean;
}) {
  return (
    <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
      accessibilityState={{ disabled, expanded }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.pressed : expanded ? colors.tint : 'transparent' }]}>
      <Glyph name={icon} size={22} color={disabled ? colors.disabled : colors.accent} />
    </Pressable>
  );
}

const attachmentOptions = [
  { source: 'camera', label: '相机', icon: 'camera-outline', testID: 'composer-add-camera' },
  { source: 'photos', label: '相册', icon: 'images-outline', testID: 'composer-add-photo' },
  { source: 'files', label: '文件', icon: 'attach-outline', testID: 'composer-add-file' },
] as const satisfies readonly { source: AttachmentSource; label: string; icon: IconName; testID: string }[];

export function AttachmentTray({ open, canAddFiles, canAddImages, pick, colors }: {
  open: boolean; canAddFiles: boolean; canAddImages: boolean; pick: (source: AttachmentSource) => void; colors: MobileColors;
}) {
  return (
    <MotionPanel open={open} style={[styles.attachmentTray, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
      {attachmentOptions.map(({ source, label, icon, testID }) => {
        const disabled = source === 'files' ? !canAddFiles : !canAddImages;
        return (
          <Pressable key={source} testID={testID} accessibilityRole="button" accessibilityLabel={t(label)}
            accessibilityState={{ disabled }} accessibilityHint={source !== 'files' && canAddFiles && disabled ? t('切换到支持图片的模型后可添加') : undefined}
            disabled={disabled} onPress={() => pick(source)}
            style={({ pressed }) => [styles.attachmentAction, { backgroundColor: pressed ? colors.pressed : colors.raised }]}>
            <View style={[styles.attachmentIcon, { backgroundColor: disabled ? colors.raised : colors.tint }]}>
              <Glyph name={icon} size={22} color={disabled ? colors.disabled : colors.accent} />
            </View>
            <Text style={[styles.attachmentLabel, { color: disabled ? colors.disabled : colors.text }]}>{t(label)}</Text>
          </Pressable>
        );
      })}
    </MotionPanel>
  );
}

export function DraftAttachments({ attachments, disabled, remove, colors }: {
  attachments: readonly MobileDraftAttachment[]; disabled: boolean; remove: (id: string) => void; colors: MobileColors;
}) {
  if (!attachments.length) return null;
  return (
    <ScrollView horizontal overScrollMode="never" bounces={false} style={styles.drafts} contentContainerStyle={styles.draftContent} keyboardShouldPersistTaps="handled"
      showsHorizontalScrollIndicator={false}>
      {attachments.map(file => (
        <View key={file.id} style={[styles.draftFile, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
          {file.mimeType.startsWith('image/')
            ? <Image source={{ uri: file.uri }} style={[styles.thumbnail, { backgroundColor: colors.raised }]} />
            : <View style={[styles.fileIcon, { backgroundColor: colors.tint }]}><Glyph name="document-text-outline" size={17} color={colors.accent} /></View>}
          <View style={styles.fileLabels}>
            <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.fileName, { color: colors.text }]}>{file.name}</Text>
            <Text numberOfLines={1} style={[styles.fileSize, { color: colors.muted }]}>{attachmentSizeLabel(file.size)}</Text>
          </View>
          <Pressable testID={`composer-remove-${file.id}`} accessibilityRole="button" accessibilityLabel={t('移除附件 {{name}}', { name: file.name })}
            disabled={disabled} accessibilityState={{ disabled }} onPress={() => remove(file.id)} hitSlop={6}
            style={({ pressed }) => [styles.remove, { backgroundColor: pressed ? colors.pressed : 'transparent' }]}>
            <Glyph name="close" size={17} color={disabled ? colors.disabled : colors.secondary} />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

export function ModelChooser({ open, close, select, options, selectedId, changing, error, colors }: {
  open: boolean; close: () => void; select: (id: string) => void; options: readonly MobileModelOption[];
  selectedId?: string; changing?: string; error?: string; colors: MobileColors;
}) {
  return (
    <MotionPanel open={open} style={styles.overlay}>
      <Pressable style={styles.scrim} onPress={close} accessible={false} />
      <View accessibilityViewIsModal style={[styles.sheet, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
        <View style={styles.sheetHead}>
          <Text accessibilityRole="header" style={[styles.sheetTitle, { color: colors.text }]}>{t('选择模型')}</Text>
          <IconButton colors={colors} label={t('关闭模型选择')} icon="close" onPress={close} flat testID="composer-model-close" />
        </View>
        {error ? <Notice text={error} colors={colors} error /> : null}
        <ScrollView accessibilityRole="radiogroup" overScrollMode="never" bounces={false} style={styles.optionList} keyboardShouldPersistTaps="handled">
          {options.map(option => {
            const selected = option.id === selectedId;
            const busy = option.id === changing;
            return (
              <Pressable key={option.id} testID={`composer-model-${option.id}`} disabled={!!changing}
                accessibilityRole="radio" accessibilityState={{ checked: selected, busy, disabled: !!changing }}
                accessibilityLabel={[option.label, option.provider, option.acceptsImages ? t('支持图片') : undefined].filter(Boolean).join(t('，'))}
                style={({ pressed }) => [styles.modelRow, { backgroundColor: pressed ? colors.pressed : selected ? colors.tint : colors.page }]}
                onPress={() => select(option.id)}>
                <View style={styles.optionLabels}>
                  <Text numberOfLines={1} style={[styles.optionName, { color: colors.text }]}>{option.label}</Text>
                  {option.provider || busy ? <Text numberOfLines={1} style={[styles.optionMeta, { color: colors.muted }]}>{busy ? t('正在切换…') : option.provider}</Text> : null}
                </View>
                {option.acceptsImages ? <Glyph name="image-outline" size={16} color={colors.secondary} /> : null}
                {selected ? <Glyph name="checkmark" size={19} color={colors.accent} /> : null}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    </MotionPanel>
  );
}

const styles = StyleSheet.create({
  action: { width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  attachmentTray: { flexDirection: 'row', padding: 7, gap: 7, borderRadius: 19 },
  attachmentAction: { flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 13, paddingVertical: 8, paddingHorizontal: 3, gap: 4 },
  attachmentIcon: { width: 35, height: 35, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  attachmentLabel: { fontSize: 13, lineHeight: 18, fontWeight: '600', textAlign: 'center' },
  drafts: { flexGrow: 0 },
  draftContent: { gap: 6, alignItems: 'center' },
  draftFile: { alignItems: 'center', flexDirection: 'row', borderRadius: 14, padding: 5, height: 51, width: 177, gap: 6 },
  thumbnail: { width: 39, height: 39, borderRadius: 9 },
  fileIcon: { width: 39, height: 39, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  fileLabels: { flex: 1, gap: 2 },
  fileName: { fontSize: 12, lineHeight: 15, fontWeight: '600' },
  fileSize: { fontSize: 11, lineHeight: 14 },
  remove: { width: 30, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  overlay: { ...StyleSheet.absoluteFill, justifyContent: 'flex-end', zIndex: 5 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.32)' },
  sheet: { maxHeight: '70%', margin: 8, padding: 10, borderRadius: 24, gap: 5 },
  sheetHead: { paddingLeft: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { fontSize: 17, lineHeight: 23, fontWeight: '700', flexShrink: 1 },
  optionList: { flexGrow: 0, flexShrink: 1 },
  modelRow: { minHeight: 49, borderRadius: 13, paddingHorizontal: 10, paddingVertical: 7, gap: 8, flexDirection: 'row', alignItems: 'center' },
  optionLabels: { flex: 1, gap: 1 },
  optionName: { fontSize: 14, lineHeight: 19, fontWeight: '600' },
  optionMeta: { fontSize: 12, lineHeight: 16 },
});
