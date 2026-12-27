import { useDeferredValue, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { t } from '../i18n';
import type { MobileModel, MobileThreadRef } from '../model';
import { Button, DetailHeader, EmptyState, Glyph, IconButton, connectionPresentation, errorText } from './Primitives';
import { WorkspaceIdentity } from './RemoteImages';
import { draftLabel, openTarget, recentKey, rowKey } from './mobileTasks';
import { inputColors, layout, type MobileColors } from './theme';

type Search = { query: string; drafts: boolean };

export function DestinationScreen({ colors, model, close, choose, initial, share, busy, pair }: {
  colors: MobileColors; model: MobileModel; close: () => void; initial?: Search; share?: ReactNode; busy?: boolean; pair: () => void;
  choose: (ref: MobileThreadRef, search: Search) => void;
}) {
  const input = useRef<TextInput>(null);
  const [query, setQuery] = useState(initial?.query ?? '');
  const [drafts, setDrafts] = useState(initial?.drafts ?? false);
  const filter = useDeferredValue(query.trim().toLowerCase());
  const sharing = !!share;
  const paired = model.devices.some(device => device.state !== 'revoked');
  const filtering = !!filter || drafts;
  function clear() {
    input.current?.clear();
    setQuery('');
  }
  function refresh() {
    void model.refresh().catch((error: unknown) => Alert.alert(t('刷新失败'), errorText(error, t('请检查设备连接后再试。'))));
  }
  const rows = useMemo(() => {
    const recent = new Map(model.recent.map((ref, i) => [recentKey(ref), i]));
    const words = filter.split(/\s+/);
    return model.devices.flatMap(device => device.state === 'revoked' ? [] :
      (sharing ? device.agents : [...device.agents, ...device.conversations]).flatMap(conversation => {
        if (conversation.archived || (!sharing && !filter && !drafts && conversation.excludeFromRecents)) return [];
        const text = [conversation.title, conversation.workspaceName, device.name].join(' ').toLowerCase();
        if (!words.every(term => text.includes(term))) return [];
        const item = { device, conversation };
        return drafts && !draftLabel(model, openTarget(item)) ? [] : [item];
      })).sort((a, b) => (recent.get(rowKey(a)) ?? Infinity) - (recent.get(rowKey(b)) ?? Infinity) ||
        b.conversation.updatedAt - a.conversation.updatedAt);
  }, [model, filter, sharing, drafts]);
  const { width, fontScale } = useWindowDimensions();
  const searchLabel = sharing ? t('工作区或设备名') : t('会话、工作区或设备名');
  const placeholder = width / fontScale < 340 ? sharing ? t('工作区') : t('搜索会话') : searchLabel;
  return <View style={layout.fill}>
    <DetailHeader colors={colors} title={sharing ? t('分享到工作区') : t('搜索会话')} close={close} />
    {share}
    <View style={styles.tools}>
      <View style={[styles.inputRow, { backgroundColor: colors.page, borderColor: colors.line }]}>
        <Glyph name="search-outline" size={18} color={colors.muted} />
        <TextInput testID="destination-search" accessibilityLabel={searchLabel} ref={input} numberOfLines={1} defaultValue={initial?.query ?? ''} onChangeText={setQuery}
          placeholder={placeholder} placeholderTextColor={colors.muted} autoFocus={!sharing} autoCorrect={false} returnKeyType="search" autoCapitalize="none"
          style={[styles.input, { color: colors.text }]} {...inputColors(colors)} />
        {query.length ? <IconButton colors={colors} icon="close-circle-outline" label={t('清空搜索')} flat onPress={clear} /> : null}
      </View>
      {!sharing && <Pressable accessibilityRole="button" accessibilityState={{ selected: drafts }} testID="search-drafts"
        style={[styles.drafts, { backgroundColor: drafts ? colors.action : colors.raised }]} onPress={() => { Keyboard.dismiss(); setDrafts(!drafts); }}>
        <Text style={{ color: drafts ? colors.onAction : colors.text, fontWeight: '600' }}>{t('草稿')}</Text>
      </Pressable>}
    </View>
    <FlatList style={layout.fill} testID="destination-results" data={rows} keyExtractor={rowKey} contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets
      ListEmptyComponent={<EmptyState colors={colors} icon="search-outline" title={drafts ? t('没有匹配的草稿') :
        sharing && !filtering ? t('没有可用的工作区') : t('没有匹配的会话')}
        detail={!paired ? t('先连接一台设备') : filtering ? t('试试其他名称，或清空搜索。') : t('请在电脑上创建工作区，或检查设备连接。')}
        action={!paired ? <Button colors={colors} label={t('添加设备')} onPress={pair} />
          : filtering ? <Button colors={colors} kind="secondary" label={t('清空搜索')} onPress={() => { clear(); setDrafts(false); }} />
          : <Button colors={colors} kind="secondary" label={t('重试')} busy={model.refreshing} onPress={refresh} />} />}
      renderItem={({ item }) => {
        const { device, conversation } = item;
        const title = sharing ? conversation.workspaceName : conversation.title || conversation.workspaceName;
        const detail = [device.name, conversation.workspaceName !== title && conversation.workspaceName,
          device.state !== 'online' && t(connectionPresentation[device.state].label), draftLabel(model, openTarget(item))].filter(Boolean).join(' · ');
        return <Pressable testID={`destination-${device.id}-${conversation.target.kind}-${conversation.target.id}`}
          accessibilityRole="button" accessibilityLabel={[title, detail].join(t('，'))} disabled={busy}
          onPress={() => choose(openTarget(item), { query, drafts })}
          style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.pressed : colors.page }]}>
          <WorkspaceIdentity title={conversation.workspaceName || title} glyph={conversation.icon} kind="agent" colors={colors}
            hostId={device.id} workspaceId={conversation.workspaceId} mediaVersion={device.mediaVersion}
            online={device.state === 'online'} loadAvatar={model.loadWorkspaceAvatar} />
          <View style={layout.fill}>
            <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>{title}</Text>
            <Text style={[styles.detail, { color: colors.muted }]} numberOfLines={2}>{detail}</Text>
          </View>
          <Glyph name="chevron-forward" color={colors.muted} size={17} />
        </Pressable>;
      }} />
  </View>;
}

const styles = StyleSheet.create({
  tools: { margin: 15, flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  inputRow: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minWidth: 0, minHeight: 46, fontSize: 15, paddingHorizontal: 8 },
  drafts: { justifyContent: 'center', alignItems: 'center', paddingHorizontal: 13, borderRadius: 14, minHeight: 46 },
  content: { paddingHorizontal: 15, gap: 7, paddingBottom: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 16, padding: 13 },
  title: { fontSize: 16, fontWeight: '600' },
  detail: { fontSize: 13, lineHeight: 18, marginTop: 4 },
});
