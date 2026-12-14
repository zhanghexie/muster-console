import { useMemo, useState } from 'react';
import { Alert, Animated, FlatList, I18nManager, Modal, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { MobileConversation, MobilePhase } from '@muster/mobile-protocol';
import { getMobileLocale, t, type MobileLocale } from '../i18n';
import type { MobileDevice, MobileModel, MobileThreadRef } from '../model';
import { BoardScopeButton, BoardScopeDialog, boardScopeOptions, boardWorkspaceKey, emptyBoardScope, reconcileBoardScope } from './BoardScopeFilter';
import { FrostedSurface } from './FrostedSurface';
import { useMobilePresence, useMotionReveal } from './motion';
import { Button, EmptyState, Glyph, IconButton, PageHeading, Pill, connectionPresentation, errorText, phasePresentation, platforms, toneColors, type IconName } from './Primitives';
import { WorkspaceIdentity } from './RemoteImages';
import { layout, type MobileColors } from './theme';

export type MobileTab = 'recent' | 'contacts' | 'board';
type OwnedConversation = { device: MobileDevice; conversation: MobileConversation };
type BoardGroup = Exclude<MobilePhase, 'idle'> | 'archived';
export type BoardFilter = BoardGroup | 'all';

const tabs = [
  { key: 'recent', label: '最近对话', icon: 'chatbubbles-outline', selectedIcon: 'chatbubbles' },
  { key: 'contacts', label: '工作区', icon: 'folder-outline', selectedIcon: 'folder' },
  { key: 'board', label: '全局看板', icon: 'grid-outline', selectedIcon: 'grid' },
] as const satisfies readonly { key: MobileTab; label: string; icon: IconName; selectedIcon: IconName }[];
export const tabOrder = tabs.map(({ key }) => key);
const tabGap = 7;
const tabPadding = 5;
const tabInset = tabPadding + StyleSheet.hairlineWidth;
const contentPaddingBottom = 20;
const tabRadius = 23;

const boardGroups = ['needs_you', 'working', 'done', 'error', 'archived'] as const satisfies readonly BoardGroup[];
const archivedPresentation = { label: '已归档', tone: 'plain', icon: 'archive-outline' } as const;
const filters = ['all', ...boardGroups] as const;

function boardPresentation(group: MobilePhase | 'archived') {
  return group === 'archived' ? archivedPresentation : phasePresentation[group];
}

function boardGroupOf(conversation: MobileConversation): BoardGroup {
  if (conversation.archived) return 'archived';
  return conversation.phase === 'idle' ? 'working' : conversation.phase;
}

function compareConversations(a: OwnedConversation, b: OwnedConversation, locale: MobileLocale): number {
  return b.conversation.updatedAt - a.conversation.updatedAt || a.conversation.title.localeCompare(b.conversation.title, locale);
}

function activeSchedulerConversation(conversation: MobileConversation): boolean {
  return conversation.updatedAt > 0 || !!conversation.preview || conversation.phase !== 'idle';
}

function oneLinePreview(conversation: MobileConversation): string | undefined {
  return conversation.preview?.trim().replace(/\s+/g, ' ');
}

function openTarget({ device, conversation }: OwnedConversation): MobileThreadRef {
  return { hostId: device.id, ...conversation.target };
}

function rowKey({ device, conversation }: OwnedConversation): string {
  return recentKey({ hostId: device.id, ...conversation.target });
}

function recentKey(ref: MobileThreadRef): string {
  return JSON.stringify([ref.hostId, ref.kind, ref.id]);
}

function dayNumber(time: Date): number {
  return Math.round(Date.UTC(time.getFullYear(), time.getMonth(), time.getDate()) / 86_400_000);
}

let englishDate: Intl.DateTimeFormat | undefined;
let englishDateWithYear: Intl.DateTimeFormat | undefined;

export function formatConversationTime(timestamp: number, now = new Date()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const local = new Date(timestamp);
  if (!Number.isFinite(local.getTime())) return '';
  const days = dayNumber(now) - dayNumber(local);
  if (days === 0) return `${String(local.getHours()).padStart(2, '0')}:${String(local.getMinutes()).padStart(2, '0')}`;
  if (days === 1) return t('昨天');
  if (getMobileLocale() === 'en') {
    const format = now.getFullYear() === local.getFullYear()
      ? (englishDate ??= new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }))
      : (englishDateWithYear ??= new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }));
    return format.format(local);
  }
  return now.getFullYear() === local.getFullYear()
    ? `${local.getMonth() + 1}月${local.getDate()}日`
    : `${local.getFullYear()}/${local.getMonth() + 1}/${local.getDate()}`;
}

function refreshControl(model: MobileModel, colors: MobileColors) {
  return <RefreshControl refreshing={model.refreshing} colors={[colors.accent]} tintColor={colors.accent} onRefresh={() => {
    void model.refresh().catch((error: unknown) => Alert.alert(t('刷新失败'), errorText(error, t('请检查设备连接后再试。'))));
  }} />;
}

export function TabBar({ selected, select, position, attention, colors }: {
  selected: MobileTab; select: (tab: MobileTab) => void; position: Animated.AnimatedInterpolation<number>; attention: number; colors: MobileColors;
}) {
  const [width, setWidth] = useState(0);
  const pillWidth = Math.max(0, (width - tabInset * 2 - tabGap * (tabs.length - 1)) / tabs.length);
  const step = (pillWidth + tabGap) * (I18nManager.isRTL ? -1 : 1);
  const translateX = useMemo(() => position.interpolate({ inputRange: [0, 1], outputRange: [0, step] }), [position, step]);
  return (
    <View testID="home-tab-bar" pointerEvents="box-none" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[styles.tabBar, layout.navigation, { borderColor: colors.line }]}>
      <FrostedSurface testID="home-tab-material" colors={colors} radius={tabRadius} />
      {pillWidth > 0 ? <Animated.View testID="home-tab-indicator" pointerEvents="none" accessible={false} importantForAccessibility="no"
        style={[styles.tabPill, { width: pillWidth, backgroundColor: colors.tint, transform: [{ translateX }] }]} /> : null}
      {tabs.map((tab) => {
        const active = tab.key === selected;
        const tint = active ? colors.accent : colors.secondary;
        return (
          <Pressable testID={`nav-${tab.key}`} key={tab.key} accessibilityRole="tab" accessibilityState={{ selected: active }}
            accessibilityLabel={tab.key === 'board' && attention ? [t(tab.label), t('{{n}} 项需要你', { n: attention })].join(t('，')) : t(tab.label)}
            onPress={() => select(tab.key)} style={({ pressed }) => [styles.tab, { backgroundColor: active && !pillWidth ? colors.tint : !active && pressed ? colors.pressed : 'transparent' }]}>
            <View style={styles.tabIcon}>
              <Glyph name={active ? tab.selectedIcon : tab.icon} color={tint} size={21} />
              {tab.key === 'board' && attention ? <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.tabDot, { backgroundColor: colors.accent, borderColor: active ? colors.tint : colors.page }]} /> : null}
            </View>
            <Text style={[styles.tabText, { color: tint }]}>{t(tab.label)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function ConversationRow({ item, colors, variant, open, loadAvatar, actions, pinned, unread, stackMetadata = false }: {
  item: OwnedConversation; colors: MobileColors; variant: 'recent' | 'contact'; open: () => void;
  loadAvatar?: MobileModel['loadWorkspaceAvatar']; actions?: () => void; pinned?: boolean; unread?: boolean; stackMetadata?: boolean;
}) {
  const { conversation, device } = item;
  const time = formatConversationTime(conversation.updatedAt);
  const preview = oneLinePreview(conversation);
  const title = conversation.title || conversation.workspaceName;
  const deviceStatus = device.state === 'online' ? '' : t(connectionPresentation[device.state].label);
  const metadata = stackMetadata ? [time, deviceStatus].filter(Boolean).join(' · ') : time;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, device.name, deviceStatus, pinned && t('已置顶'), unread && t('未读')]
      .filter(Boolean).join(t('，'))}
      accessibilityActions={actions ? [{ name: 'longpress', label: t('会话操作') }] : undefined}
      onAccessibilityAction={actions ? event => { if (event.nativeEvent.actionName === 'longpress') actions(); } : undefined}
      testID={`${variant}-${device.id}-${conversation.target.id}`} onPress={open} onLongPress={actions}
      style={({ pressed }) => [styles.conversation, variant === 'contact' ? styles.contactRow : layout.hairline,
        { backgroundColor: pressed ? colors.pressed : colors.page, borderColor: colors.line }]}
    >
      <View>
        <WorkspaceIdentity title={conversation.workspaceName || title} glyph={conversation.icon} kind="agent" colors={colors}
          hostId={device.id} workspaceId={conversation.workspaceId} mediaVersion={device.mediaVersion}
          online={device.state === 'online'} loadAvatar={loadAvatar} />
        {unread ? <View accessible={false} testID={`unread-${device.id}-${conversation.target.kind}-${conversation.target.id}`}
          style={[styles.unreadBadge, { backgroundColor: colors.accent, borderColor: colors.page }]} /> : null}
      </View>
      <View style={styles.rowText}>
        <View style={[styles.rowTitleLine, stackMetadata && styles.stackedTitle]}>
          <View style={styles.titleWithPin}>
            {pinned ? <Glyph name="pin" color={colors.secondary} size={13} /> : null}
            <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={stackMetadata ? 2 : 1}>{title}</Text>
          </View>
          {variant === 'recent' && metadata ? <Text numberOfLines={stackMetadata ? 2 : 1}
            style={[styles.meta, { color: colors.muted }]}>{metadata}</Text> : null}
          {variant === 'contact' ? <Glyph name="chevron-forward" color={colors.muted} size={17} /> : null}
        </View>
        <Text style={[styles.rowDetail, { color: colors.muted }]} numberOfLines={1} ellipsizeMode="tail">
          {variant === 'recent'
            ? preview || (conversation.phase === 'working' ? t('调度 Agent 正在处理') : t('打开对话'))
            : conversation.workspaceName !== title ? conversation.workspaceName : t('调度 Agent')}
        </Text>
        {variant === 'recent' ? <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.deviceMeta, { color: colors.muted }]}>{device.name}{!stackMetadata && deviceStatus ? ` · ${deviceStatus}` : ''}</Text> : null}
      </View>
      {conversation.phase === 'needs_you' ? <View style={[styles.attentionDot, { backgroundColor: colors.accent }]} /> : null}
    </Pressable>
  );
}

function RecentActions({ open, item, pinned, togglePin, requestClose, dismiss, colors }: {
  open: boolean; item?: OwnedConversation; pinned: boolean; togglePin?: () => void; requestClose: () => void;
  dismiss: () => void; colors: MobileColors;
}) {
  const { mounted, progress, offset } = useMobilePresence(open, { kind: 'menu', from: 10, appear: true });
  if (!mounted || !item) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={dismiss}>
      <Animated.View pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open}
        importantForAccessibility={open ? 'auto' : 'no-hide-descendants'} style={[styles.menuFrame, { opacity: progress }]}>
        <Pressable style={[StyleSheet.absoluteFill, styles.menuBackdrop]} testID="dismiss-recent-actions"
          accessibilityRole="button" accessibilityLabel={t('取消会话操作')} onPress={dismiss} />
        <Animated.View testID="recent-actions" accessibilityViewIsModal
          style={[styles.recentMenu, layout.hairline, layout.floating, {
            backgroundColor: colors.page, borderColor: colors.line, transform: [{ translateY: offset }],
          }]}>
          <Text style={[styles.menuTitle, { color: colors.secondary }]} numberOfLines={2}>
            {item.conversation.title || item.conversation.workspaceName}
          </Text>
          {togglePin ? <Button colors={colors} testID="recent-pin" kind="secondary" icon={pinned ? 'pin' : 'pin-outline'}
            label={pinned ? t('取消置顶') : t('置顶')} onPress={togglePin} /> : null}
          <Button colors={colors} testID="recent-close" kind="secondary" icon="close-outline" label={t('关闭')} onPress={requestClose} />
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

export function Recent({ model, colors, open, pair, contacts, settings, active = true, bottomClearance = 0 }: {
  model: MobileModel; colors: MobileColors; open: (ref: MobileThreadRef) => void; pair: () => void; contacts: () => void; settings: () => void;
  active?: boolean; bottomClearance?: number;
}) {
  const { width, fontScale } = useWindowDimensions();
  const stackMetadata = width <= 420 && fontScale >= 1.4;
  const [menu, setMenu] = useState<{ open: boolean; item: OwnedConversation }>();
  if (!active && menu?.open) setMenu({ ...menu, open: false });
  const pinned = useMemo(() => new Set(model.pinnedRecent?.map(recentKey)), [model.pinnedRecent]);
  const unread = useMemo(() => new Set(model.unreadRecent?.map(recentKey)), [model.unreadRecent]);
  const recent = useMemo(() => {
    const devices = new Map(model.devices.map(device => [device.id, device]));
    const targets = new Map(model.devices.map(device => [device.id, {
      agent: new Map(device.agents.map(item => [item.target.id, item])),
      worker: new Map(device.conversations.map(item => [item.target.id, item])),
    }]));
    return model.recent.flatMap(ref => {
      const device = devices.get(ref.hostId);
      const conversation = targets.get(ref.hostId)?.[ref.kind].get(ref.id);
      return device && conversation ? [{ device, conversation }] : [];
    });
  }, [model.devices, model.recent]);
  const onlineCount = model.devices.filter((device) => device.state === 'online').length;
  const menuPinned = !!menu && pinned.has(rowKey(menu.item));
  const menuOpen = active && !!menu?.open && recent.some(item => rowKey(item) === rowKey(menu.item));

  function dismissMenu() {
    setMenu(current => current ? { ...current, open: false } : current);
  }

  function removeFromRecents(item: OwnedConversation) {
    dismissMenu();
    void model.removeRecent(openTarget(item)).catch((error: unknown) => {
      Alert.alert(t('无法从最近对话移除'), errorText(error, t('请稍后重试。')));
    });
  }

  return (
    <View style={layout.fill}>
      <FlatList
      key="recent"
      testID="recent-feed"
      overScrollMode="never"
      style={layout.fill}
      contentContainerStyle={[styles.content, { paddingBottom: contentPaddingBottom + bottomClearance }]}
      scrollIndicatorInsets={{ bottom: bottomClearance }}
      data={recent}
      keyExtractor={rowKey}
      refreshControl={refreshControl(model, colors)}
      ListHeaderComponent={<PageHeading colors={colors} title={t('最近对话')} detail={model.devices.length ? t('调度 Agent · {{n}} 台在线', { n: onlineCount }) : t('跨设备的调度对话')}
        action={<IconButton colors={colors} label={t('设置')} icon="settings-outline" testID="open-settings" onPress={settings} />} />}
      ListEmptyComponent={<EmptyState
        colors={colors} icon="chatbubbles-outline"
        title={model.ready ? (model.devices.length ? t('还没有最近对话') : t('添加第一台设备')) : t('正在加载设备')}
        detail={model.ready ? (model.devices.length ? t('从工作区打开调度 Agent，开始对话。') : t('在桌面 Muster 的远程访问设置中生成配对链接。')) : t('正在读取此手机的配对记录。')}
        action={model.ready ? <Button colors={colors} icon={model.devices.length ? 'folder-outline' : 'add-outline'}
          label={model.devices.length ? t('打开工作区') : t('添加设备')} onPress={model.devices.length ? contacts : pair} testID={model.devices.length ? 'open-contacts' : 'add-first-device'} /> : undefined}
      />}
      renderItem={({ item }) => <ConversationRow colors={colors} item={item} variant="recent" open={() => open(openTarget(item))}
        loadAvatar={model.loadWorkspaceAvatar} actions={() => setMenu({ item, open: true })}
        pinned={pinned.has(rowKey(item))} unread={unread.has(rowKey(item))} stackMetadata={stackMetadata} />}
      ItemSeparatorComponent={ListGap}
      />
      <RecentActions open={menuOpen} item={menu?.item} pinned={menuPinned} colors={colors} dismiss={dismissMenu}
        requestClose={() => { if (menu) removeFromRecents(menu.item); }}
        togglePin={menu && model.setRecentPinned ? () => {
          dismissMenu();
          void model.setRecentPinned?.(openTarget(menu.item), !menuPinned).catch((error: unknown) => {
            Alert.alert(t('无法更新置顶'), errorText(error, t('请稍后重试。')));
          });
        } : undefined} />
    </View>
  );
}

function ListGap() { return <View style={styles.gap} />; }

export function Contacts({ model, colors, pair, open, deviceDetails, lockScreen, bottomClearance = 0 }: {
  model: MobileModel; colors: MobileColors; pair: () => void; open: (ref: MobileThreadRef) => void; deviceDetails: (id: string) => void;
  lockScreen?: { running: boolean; open: () => void };
  bottomClearance?: number;
}) {
  const agentCount = model.devices.reduce((total, device) => total + device.agents.length, 0);
  const lockScreenStatus = lockScreen?.running ? t('已开启') : t('未开启');
  return (
    <FlatList
      key="contacts"
      testID="contacts-feed"
      overScrollMode="never"
      style={layout.fill}
      contentContainerStyle={[styles.content, { paddingBottom: contentPaddingBottom + bottomClearance }]}
      scrollIndicatorInsets={{ bottom: bottomClearance }}
      data={model.devices}
      keyExtractor={(device) => device.id}
      refreshControl={refreshControl(model, colors)}
      ListHeaderComponent={<View>
        <PageHeading colors={colors} title={t('工作区')} detail={model.devices.length ? [t('{{n}} 位调度 Agent', { n: agentCount }), t('{{n}} 台设备', { n: model.devices.length })].join(' · ') : t('按设备查看工作区')}
          action={model.devices.length ? <Button colors={colors} kind="secondary" icon="add-outline" label={t('添加设备')} onPress={pair} testID="add-device" /> : undefined} />
        {lockScreen ? <Pressable accessibilityRole="button" accessibilityLabel={t('锁屏保持连接，{{status}}', { status: lockScreenStatus })}
          testID="contact-lock-screen-settings" onPress={lockScreen.open} style={({ pressed }) => [layout.hairline, styles.lockScreenShortcut,
            { backgroundColor: pressed ? colors.pressed : colors.page, borderColor: colors.line }]}>
          <Glyph name="lock-closed-outline" color={colors.secondary} size={19} />
          <Text style={[styles.rowTitle, styles.rowText, { color: colors.text }]}>{t('锁屏保持连接')}</Text>
          <Text style={[styles.rowDetail, { color: colors.muted }]}>{lockScreenStatus}</Text>
          <Glyph name="chevron-forward" color={colors.muted} size={16} />
        </Pressable> : null}
      </View>}
      ListEmptyComponent={<EmptyState colors={colors} icon="desktop-outline" title={model.ready ? t('还没有配对的设备') : t('正在加载设备')}
        detail={model.ready ? t('扫码或粘贴桌面 Muster 生成的配对链接。') : t('正在读取此手机的配对记录。')}
        action={model.ready ? <Button colors={colors} label={t('添加设备')} icon="add-outline" onPress={pair} testID="add-device" /> : undefined} />}
      renderItem={({ item: device }) => {
        const status = connectionPresentation[device.state];
        return (
          <View style={[styles.deviceCard, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
            <Pressable onPress={() => deviceDetails(device.id)} testID={`device-${device.id}`} accessibilityRole="button"
              accessibilityLabel={t('设备设置，{{name}}，{{status}}', { name: device.name, status: t(status.label) })}
              style={({ pressed }) => [styles.deviceHeading, { backgroundColor: pressed ? colors.pressed : colors.raised }]}>
              <View style={[styles.deviceIcon, { backgroundColor: colors.page }]}><Glyph name="desktop-outline" color={colors.secondary} size={19} /></View>
              <View style={styles.rowText}>
                <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.rowTitle, { color: colors.text }]}>{device.name}</Text>
                <Text style={[styles.rowDetail, { color: colors.muted }]}>{platforms[device.platform]}</Text>
              </View>
              <Pill colors={colors} label={t(status.label)} tone={status.tone} />
              <Glyph name="chevron-forward" color={colors.muted} size={16} />
            </Pressable>
            {device.agents.length ? device.agents.map((conversation) => (
              <ConversationRow key={`${device.id}/${conversation.target.id}`} item={{ device, conversation }} colors={colors} variant="contact" open={() => open(openTarget({ device, conversation }))} loadAvatar={model.loadWorkspaceAvatar} />
            )) : (
              <Text style={[styles.emptyDevice, { color: colors.muted }]}>{device.state === 'online' ? t('这台设备还没有调度 Agent。') : t('设备连接后显示调度 Agent。')}</Text>
            )}
          </View>
        );
      }}
      ItemSeparatorComponent={DeviceGap}
    />
  );
}

function DeviceGap() { return <View style={styles.deviceGap} />; }

function BoardCard({ item, colors, open }: { item: OwnedConversation; colors: MobileColors; open: () => void }) {
  const { conversation, device } = item;
  const status = boardPresentation(conversation.archived ? 'archived' : conversation.phase);
  const time = formatConversationTime(conversation.updatedAt);
  const preview = oneLinePreview(conversation);
  return (
    <Pressable testID={(conversation.target.kind === 'agent' ? 'board-agent-' : 'worker-') + device.id + '-' + conversation.target.id} accessibilityRole="button" onPress={open}
      accessibilityLabel={[conversation.title, t(status.label), device.name].join(t('，'))}
      style={({ pressed }) => [styles.boardCard, layout.hairline, { backgroundColor: pressed ? colors.pressed : colors.page, borderColor: colors.line }]}>
      <View style={styles.boardCardHeader}>
        <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={2}>{conversation.title}</Text>
        <Glyph name="chevron-forward" color={colors.muted} size={17} />
      </View>
      {preview ? <Text style={[styles.boardPreview, { color: colors.secondary }]} numberOfLines={1} ellipsizeMode="tail">{preview}</Text> : null}
      <View style={styles.boardMeta}>
        <Glyph name="desktop-outline" color={colors.muted} size={14} />
        <Text style={[styles.rowDetail, styles.flexText, { color: colors.muted }]} ellipsizeMode="middle" numberOfLines={1}>{device.name} · {conversation.workspaceName}{device.state === 'online' ? '' : ` · ${t(connectionPresentation[device.state].label)}`}</Text>
        {time ? <Text style={[styles.meta, { color: colors.muted }]} numberOfLines={1}>{time}</Text> : null}
      </View>
    </Pressable>
  );
}

export function Board({ model, colors, open, pair, filter, selectFilter, active = true, bottomClearance = 0 }: {
  model: MobileModel; colors: MobileColors; open: (ref: MobileThreadRef) => void; pair: () => void;
  filter: BoardFilter; selectFilter: (phase: BoardFilter) => void; active?: boolean; bottomClearance?: number;
}) {
  const [scopeOpen, setScopeOpen] = useState(false);
  const [selection, setSelection] = useState(emptyBoardScope);
  const locale = getMobileLocale();
  const options = useMemo(() => boardScopeOptions(model.devices, locale), [model.devices, locale]);
  const scope = useMemo(() => reconcileBoardScope(selection, options), [selection, options]);
  if (scope !== selection) setSelection(scope);
  if (!active && scopeOpen) setScopeOpen(false);
  const scopeCount = scope.deviceIds.length + scope.workspaceKeys.length;
  const deviceCount = useMemo(() => {
    if (!scope.workspaceKeys.length) return scope.deviceIds.length || model.devices.length;
    const selected = new Set(scope.workspaceKeys);
    return new Set(options.workspaces.filter(option => selected.has(option.id)).map(option => option.deviceId)).size;
  }, [scope, options, model.devices.length]);
  const filterMotion = useMotionReveal(JSON.stringify([filter, scope]), 'filter', active);
  const all = useMemo(() => model.devices.flatMap(device => [
    ...device.agents.filter(activeSchedulerConversation), ...device.conversations
  ].map(conversation => ({ device, conversation }))).sort((a, b) => compareConversations(a, b, locale)), [model.devices, locale]);
  const scoped = useMemo(() => {
    if (!scopeCount) return all;
    const devices = new Set(scope.deviceIds);
    const workspaces = new Set(scope.workspaceKeys);
    return all.filter(({ device, conversation }) => (!devices.size || devices.has(device.id)) &&
      (!workspaces.size || workspaces.has(boardWorkspaceKey(device.id, conversation.workspaceId))));
  }, [all, scope, scopeCount]);
  const byGroup = useMemo(() => {
    const grouped = new Map<BoardGroup, OwnedConversation[]>(boardGroups.map((group) => [group, []]));
    for (const item of scoped) grouped.get(boardGroupOf(item.conversation))?.push(item);
    return grouped;
  }, [scoped]);
  const sections = boardGroups.flatMap((group) => {
    const data = byGroup.get(group) ?? [];
    return data.length && (filter === 'all' || filter === group) ? [{ group, key: group, data }] : [];
  });
  return (
    <View style={layout.fill}>
      <SectionList
        key="board"
        testID="board-feed"
        overScrollMode="never"
        style={layout.fill}
        contentContainerStyle={[styles.content, { paddingBottom: contentPaddingBottom + bottomClearance }]}
        scrollIndicatorInsets={{ bottom: bottomClearance }}
        sections={sections}
        keyExtractor={rowKey}
        stickySectionHeadersEnabled={false}
        refreshControl={refreshControl(model, colors)}
        ListHeaderComponent={
          <View>
            <PageHeading colors={colors} title={t('全局看板')} detail={model.devices.length
              ? [t('{{n}} 个会话', { n: scoped.length }), t('{{n}} 台设备', { n: deviceCount })].join(' · ') : t('汇总配对设备的会话')}
              action={options.devices.length ? <BoardScopeButton colors={colors} count={scopeCount} open={() => setScopeOpen(true)} /> : undefined} />
            {all.length ? <ScrollView horizontal nestedScrollEnabled overScrollMode="never" bounces={false} showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
              {filters.filter((group) => group !== 'archived' || filter === 'archived' || byGroup.get('archived')?.length).map((group) => {
                const active = group === filter;
                const name = group === 'all' ? t('全部') : t(boardPresentation(group).label);
                const count = group === 'all' ? scoped.length : byGroup.get(group)?.length ?? 0;
                return (
                  <Pressable key={group} testID={`board-filter-${group}`} onPress={() => selectFilter(group)} accessibilityRole="button"
                    accessibilityState={{ selected: active }} accessibilityLabel={[name, t('{{n}} 个会话', { n: count })].join(t('，'))}
                    style={({ pressed }) => [styles.filter, { backgroundColor: active ? colors.tint : pressed ? colors.pressed : colors.raised }]}
                  >
                    <Text style={[styles.filterText, { color: active ? colors.accent : colors.secondary }]}>{name}</Text>
                  </Pressable>
                );
              })}
            </ScrollView> : null}
          </View>
        }
        ListEmptyComponent={<Animated.View style={filterMotion}>
          <EmptyState colors={colors} icon="grid-outline"
            title={model.ready ? (model.devices.length ? t('没有匹配的会话') : t('先连接一台设备')) : t('正在加载会话')}
            detail={model.ready ? (model.devices.length ? (scopeCount ? t('调整设备、工作区或状态筛选，查看其他会话。')
              : filter === 'all' ? t('有活动的调度对话和工作会话会出现在这里。') : t('切换状态查看其他会话。'))
              : t('配对后就可以查看设备上的对话和会话。')) : t('正在读取此手机的配对记录。')}
            action={model.ready && !model.devices.length ? <Button colors={colors} label={t('添加设备')} icon="add-outline" onPress={pair} /> : undefined} />
        </Animated.View>}
        renderSectionHeader={({ section: { group, data } }) => {
          const state = boardPresentation(group);
          const palette = toneColors(colors, state.tone);
          return (
            <Animated.View style={[styles.sectionHeading, filterMotion]}>
              <View style={[styles.sectionIcon, { backgroundColor: palette.fill }]}>
                <Glyph name={state.icon} size={17} color={palette.text} />
              </View>
              <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>{t(state.label)}</Text>
              <Text style={[styles.sectionCount, { color: colors.muted }]}>{data.length}</Text>
            </Animated.View>
          );
        }}
        renderItem={({ item }) => <Animated.View style={filterMotion}>
          <BoardCard item={item} colors={colors} open={() => open(openTarget(item))} />
        </Animated.View>}
        ItemSeparatorComponent={ListGap}
      />
      <BoardScopeDialog open={active && scopeOpen} dismiss={() => setScopeOpen(false)} options={options}
        scope={scope} choose={next => setSelection(reconcileBoardScope(next, options))} colors={colors} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, flexGrow: 1 },
  gap: { height: 7 },
  deviceGap: { height: 13 },
  conversation: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 84, borderRadius: 17, paddingHorizontal: 13, paddingVertical: 11 },
  titleWithPin: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 5 },
  unreadBadge: { position: 'absolute', top: -2, end: -3, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  menuFrame: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  menuBackdrop: { backgroundColor: '#00000055' },
  recentMenu: { width: '100%', maxWidth: 320, borderRadius: 20, padding: 12, gap: 7 },
  menuTitle: { paddingHorizontal: 6, paddingVertical: 3, fontSize: 14, fontWeight: '600', lineHeight: 20 },
  contactRow: { minHeight: 69, borderRadius: 0, paddingVertical: 9 },
  rowText: { flex: 1, minWidth: 0, gap: 4 },
  rowTitleLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  stackedTitle: { flexDirection: 'column', alignItems: 'stretch', gap: 2 },
  rowTitle: { flexShrink: 1, fontSize: 16, lineHeight: 21, fontWeight: '600' },
  rowDetail: { fontSize: 13, lineHeight: 18 },
  deviceMeta: { fontSize: 12, lineHeight: 16 },
  meta: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], flexShrink: 0 },
  flexText: { flex: 1, minWidth: 0 },
  attentionDot: { width: 7, height: 7, borderRadius: 4 },
  deviceCard: { borderRadius: 22, overflow: 'hidden' },
  deviceHeading: { flexDirection: 'row', minHeight: 67, alignItems: 'center', gap: 9, paddingHorizontal: 13, paddingVertical: 10 },
  lockScreenShortcut: { flexDirection: 'row', minHeight: 52, alignItems: 'center', gap: 9, paddingHorizontal: 13,
    paddingVertical: 9, marginBottom: 13, borderRadius: 16 },
  deviceIcon: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  emptyDevice: { fontSize: 13, lineHeight: 19, paddingVertical: 14, paddingHorizontal: 14 },
  tabBar: { flexDirection: 'row', justifyContent: 'space-evenly', gap: tabGap, borderWidth: StyleSheet.hairlineWidth, borderRadius: tabRadius, padding: tabPadding, marginHorizontal: 17, marginTop: 3, marginBottom: 7 },
  tabPill: { position: 'absolute', top: tabInset, bottom: tabInset, start: tabInset, borderRadius: 18 },
  tab: { minHeight: 50, flex: 1, gap: 3, justifyContent: 'center', alignItems: 'center', borderRadius: 18, paddingVertical: 5, paddingHorizontal: 2 },
  tabIcon: { position: 'relative' },
  tabDot: { position: 'absolute', width: 9, height: 9, borderRadius: 5, borderWidth: 1, right: -4, top: -2 },
  tabText: { fontSize: 11, lineHeight: 15, fontWeight: '600', textAlign: 'center' },
  filters: { gap: 7, paddingBottom: 8 },
  filter: { minHeight: 44, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 15, justifyContent: 'center' },
  filterText: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', paddingTop: 14, paddingBottom: 9, gap: 8 },
  sectionIcon: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  sectionTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700' },
  sectionCount: { fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  boardCard: { minHeight: 75, justifyContent: 'center', gap: 6, borderRadius: 17, paddingHorizontal: 14, paddingVertical: 10 },
  boardCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  boardPreview: { fontSize: 14, lineHeight: 20 },
  boardMeta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
});
