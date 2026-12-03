import { useState, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { MobileMessagePart } from '@muster/mobile-protocol';
import { NativeMarkdown } from './NativeMarkdown';
import { Glyph, type IconName } from './Primitives';
import { MotionPanel } from './motion';
import type { MobileColors } from './theme';

type DetailPart = Exclude<MobileMessagePart, { kind: 'question' | 'approval' }>;
const toolStatus = {
  running: { label: '执行中', tone: 'text' }, ok: { label: '已完成', tone: 'secondary' },
  error: { label: '失败', tone: 'text' }, cancelled: { label: '已取消', tone: 'muted' },
} as const;
const planStatus = { pending: '待执行', executing: '执行中', done: '已完成', abandoned: '已放弃' } as const;

function FoldCard({ title, status, icon, accent, colors, children, testID }: {
  title: string; status?: string; icon: IconName; accent?: string; colors: MobileColors; children?: ReactNode; testID?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={[styles.card, { backgroundColor: colors.page, borderColor: colors.line }]}>
      <Pressable disabled={!children} accessibilityRole={children ? 'button' : undefined} accessibilityState={children ? { expanded: open } : undefined}
        testID={testID} style={styles.heading} onPress={() => setOpen(value => !value)}>
        <Glyph name={icon} size={17} color={accent || colors.secondary} />
        <Text selectable={!children} style={[styles.title, { color: colors.text }]} numberOfLines={2}>{title}</Text>
        {status ? <Text style={[styles.status, { color: accent || colors.muted }]}>{status}</Text> : null}
        {children ? <Glyph name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.muted} /> : null}
      </Pressable>
      {children ? <MotionPanel open={open} style={styles.details}>{children}</MotionPanel> : null}
    </View>
  );
}

function CodeDetail({ label, text, colors }: { label: string; text?: string; colors: MobileColors }) {
  return text ? <View style={styles.codeDetail}>
    <Text style={[styles.status, { color: colors.secondary }]}>{label}</Text>
    <Text selectable style={[styles.code, { color: colors.text, backgroundColor: colors.raised }]}>{text}</Text>
  </View> : null;
}

export function TranscriptDetail({ part, colors }: { part: DetailPart; colors: MobileColors }) {
  if (part.kind === 'thinking') return <FoldCard title="思考过程" icon="bulb-outline" colors={colors} testID="transcript-thinking">
    <NativeMarkdown text={part.text} colors={colors} foreground={colors.secondary} />
  </FoldCard>;
  if (part.kind === 'tool') {
    const status = toolStatus[part.status];
    return <FoldCard title={part.name} status={status.label} icon="construct-outline" accent={colors[status.tone]} colors={colors} testID={`transcript-tool-${part.id}`}>
      {part.input || part.output || part.patch ? <>
        <CodeDetail label="输入" text={part.input} colors={colors} />
        <CodeDetail label="结果" text={part.output} colors={colors} />
        <CodeDetail label="改动" text={part.patch} colors={colors} />
      </> : null}
    </FoldCard>;
  }
  if (part.kind === 'plan') return <FoldCard title="执行计划" status={planStatus[part.status]} icon="list-outline" colors={colors} testID="transcript-plan">
    {part.markdown ? <NativeMarkdown text={part.markdown} colors={colors} /> : part.steps.map((step, index) => (
      <View key={`${step.step}-${index}`} style={styles.planItem}>
        <Glyph name={step.completed ? 'checkmark-circle-outline' : 'ellipse-outline'} color={step.completed ? colors.text : colors.muted} size={17} />
        <View style={styles.flex}><NativeMarkdown text={step.text} colors={colors} /></View>
      </View>
    ))}
  </FoldCard>;
  if (part.kind === 'changes') return <FoldCard title="文件变更" status={part.state === 'collecting' ? '统计中' : part.state === 'error' ? '统计失败' : `${part.files.length} 个文件`}
    icon="git-branch-outline" colors={colors} testID="transcript-changes">
    {part.files.length ? part.files.map(file => <View key={file.path} style={styles.planItem}>
      <Text selectable style={[styles.flex, { color: colors.text }]}>{file.path}</Text>
      {file.added !== null ? <Text style={{ color: colors.text }}>+{file.added}</Text> : null}
      {file.removed !== null ? <Text style={{ color: colors.secondary }}>−{file.removed}</Text> : null}
    </View>) : null}
  </FoldCard>;
  if (part.kind === 'notice') return <View style={[styles.notice, { borderColor: colors.line, backgroundColor: part.tone === 'error' ? colors.tint : colors.raised }]}>
    <NativeMarkdown text={part.text} colors={colors} foreground={part.tone === 'error' ? colors.text : colors.secondary} />
  </View>;
  return null;
}

const styles = StyleSheet.create({
  card: { borderRadius: 13, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  heading: { minHeight: 44, alignItems: 'center', flexDirection: 'row', paddingHorizontal: 11, paddingVertical: 8, gap: 7 },
  title: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600' },
  status: { fontSize: 12, lineHeight: 17 },
  details: { paddingHorizontal: 11, paddingBottom: 10, gap: 7 },
  codeDetail: { gap: 4 },
  code: { padding: 8, borderRadius: 7, fontSize: 12, lineHeight: 17, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' },
  notice: { borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, padding: 9 },
  planItem: { alignItems: 'center', flexDirection: 'row', gap: 7 },
  flex: { flex: 1, minWidth: 0 },
});
