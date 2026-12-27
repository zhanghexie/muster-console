import { useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react';
import { Alert, Animated, FlatList, I18nManager, Modal, Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { boardGroupText, boardStateText, boardTone, mobileBoardItem,
  type BoardGroup, type BoardSummary, type MobileConversation } from '@muster/mobile-protocol';
import { getMobileLocale, t, type MobileLocale } from '../i18n';
import type { MobileDevice, MobileModel, MobileThreadRef } from '../model';
import { BoardScopeButton, BoardScopeDialog, boardScopeOptions, boardWorkspaceKey, emptyBoardScope, reconcileBoardScope } from './BoardScopeFilter';
import { useMarkdownPreview } from './NativeMarkdown';
import { FrostedSurface } from './FrostedSurface';
import { compareTasks, draftLabel, openTarget, pendingCount, rowKey, recentKey, type OwnedConversation } from './mobileTasks';
import { feedback } from './haptics';
import { SwipeActions } from './SwipeActions';
import { useTemporaryNotice } from './useTemporaryNotice';
import { MotionPanel, useMobileReducedMotion, useMobilePresence, useMotionReveal } from './motion';
import { Button, EmptyState, Glyph, IconButton, PageHeading, Pill, connectionPresentation, errorText, platforms, toneColors, type IconName } from './Primitives';
import { WorkspaceIdentity } from './RemoteImages';
import { layout, type MobileColors } from './theme';

export type MobileTab = 'recent' | 'contacts' | 'board';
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

const boardGroups = ['needsYou', 'working', 'done', 'attention', 'other', 'archived'] as const satisfies readonly BoardGroup[];
const filters = ['all', ...boardGroups] as const;
const overview = new Set<BoardGroup>(['needsYou', 'working', 'done']);
const groupStyle = {
  needsYou: { tone: 'attention', icon: 'alert-circle-outline' },
  working: { tone: 'active', icon: 'pulse-outline' },
  done: { tone: 'plain', icon: 'time-outline' },
  attention: { tone: 'attention', icon: 'warning-outline' },
  other: { tone: 'plain', icon: 'chatbubbles-outline' },
  archived: { tone: 'plain', icon: 'archive-outline' },
} as const satisfies Record<BoardGroup, { tone: 'attention' | 'active' | 'plain'; icon: IconName }>;

function boardPreview(c: MobileConversation, b: BoardSummary): string | undefined {
  if (b.state === 'partial' || b.state === 'merged') return b.total
    ? t('{{merged}}/{{total}} 个仓库已完成合入', { merged: b.merged ?? 0, total: b.total }) : t('请核对每个仓库的合入记录。');
  const detail = b.failed ? t('{{n}} 项必需检查未通过', { n: b.failed }) :
    b.missing ? t('{{n}} 项必需检查缺少依据', { n: b.missing }) : '';
  if (detail || b.desktopOnly) return [detail, b.desktopOnly && t('请在电脑端处理')].filter(Boolean).join(' · ');
  if (b.pending && b.pending > 1) return t('另有 {{n}} 项', { n: b.pending - 1 });
  if (!c.board && b.state === 'reported') return t('当前电脑未提供核验信息');
  if (b.group === 'attention') return;
  return c.preview?.trim();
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

export function formatExactTime(timestamp: number): string {
  const local = new Date(timestamp);
  if (!Number.isFinite(local.getTime())) return '';
  // Date.toLocaleString can use the Android system language even when
  // the app has an explicit language preference.
  if (getMobileLocale() === 'en') {
    return new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(local);
  }
  const clock = [local.getHours(), local.getMinutes(), local.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
  return `${local.getFullYear()}/${local.getMonth() + 1}/${local.getDate()} ${clock}`;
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
            accessibilityLabel={tab.key === 'board' && attention ? [t(tab.label), t('{{n}} 项等你处理', { n: attention })].join(t('，')) : t(tab.label)}
            onPress={() => select(tab.key)} style={({ pressed }) => [styles.tab, { backgroundColor: active && !pillWidth ? colors.tint : !active && pressed ? colors.pressed : 'transparent' }]}>
            <View style={styles.tabIcon}>
              <Glyph name={active ? tab.selectedIcon : tab.icon} color={tint} size={21} />
              {tab.key === 'board' && attention ? <View accessible={false} importantForAccessibility="no-hide-descendants" testID="board-badge" style={[styles.tabCount, { backgroundColor: colors.action, borderColor: active ? colors.tint : colors.page }]}>
                <Text maxFontSizeMultiplier={1.25} style={[styles.tabCountText, { color: colors.onAction }]}>{attention > 99 ? '99+' : attention}</Text>
              </View> : null}
            </View>
            <Text style={[styles.tabText, { color: tint }]}>{t(tab.label)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

// A short horizontal swipe can finish before the native pager takes ownership.
function useRowPress(open: () => void) {
  const start = useRef<number | undefined>(undefined);
  const moved = useRef(false);
  function track(event: GestureResponderEvent) {
    if (start.current !== undefined && Math.abs(event.nativeEvent.pageX - start.current) > 12) moved.current = true;
  }
  return {
    onTouchStart: (event: GestureResponderEvent) => { start.current = event.nativeEvent.pageX; moved.current = false; },
    onTouchMove: track,
    onPress: (event?: GestureResponderEvent) => {
      if (event?.nativeEvent) track(event);
      if (!event?.nativeEvent || !moved.current) open();
      start.current = undefined;
    },
  };
}

function CompactHeading({ title, colors, actions, visible }: { title: string; colors: MobileColors; actions: ReactNode; visible: boolean }) {
  return <MotionPanel open={visible} style={[styles.compactBar, { backgroundColor: colors.surface }]}>
    <View style={[styles.rowTitleLine, styles.compactTitle, { borderColor: colors.line }]}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.rowTitle, { color: colors.text }]}>{title}</Text>
      {actions}
    </View>
  </MotionPanel>;
}

function useCompactHeading() {
  const [compact, setCompact] = useState(false);
  const height = useRef(90);
  return {
    compact,
    measure: (value: number) => { height.current = value; },
    scroll: (y: number) => { setCompact(y > height.current); },
  };
}

function ConversationRow({ item, colors, draft, variant, open, loadAvatar, actions, pinned, unread, stackMetadata = false }: {
  item: OwnedConversation; colors: MobileColors; variant: 'recent' | 'contact'; open: () => void;
  draft?: string; loadAvatar?: MobileModel['loadWorkspaceAvatar']; actions?: () => void; pinned?: boolean; unread?: boolean; stackMetadata?: boolean;
}) {
  const { conversation, device } = item;
  const time = formatConversationTime(conversation.updatedAt);
  const preview = oneLinePreview(conversation);
  const title = conversation.title || conversation.workspaceName;
  const deviceStatus = device.state === 'online' ? '' : t(connectionPresentation[device.state].label);
  const rowPress = useRowPress(open);
  const board = mobileBoardItem(conversation);
  const action = board.desktopOnly ? t('回电脑') : board.group === 'needsYou' ? t(boardStateText[board.state]) : '';
  const metadata = stackMetadata ? [time, deviceStatus].filter(Boolean).join(' · ') : time;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={[title, device.name, deviceStatus, pinned && t('已置顶'), unread && t('未读'), draft, action]
      .filter(Boolean).join(t('，'))}
      accessibilityActions={actions ? [{ name: 'longpress', label: t('会话操作') }] : undefined}
      onAccessibilityAction={actions ? event => { if (event.nativeEvent.actionName === 'longpress') actions(); } : undefined}
      testID={`${variant}-${device.id}-${conversation.target.id}`} {...rowPress} onLongPress={actions}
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
        </View>
        <Text style={[styles.rowDetail, { color: colors.muted }]} numberOfLines={1} ellipsizeMode="tail">
          {draft ? <Text style={[styles.draftLabel, { color: colors.accent }]}>{draft} · </Text> : null}
          {variant === 'contact' && conversation.workspaceName !== title ? conversation.workspaceName
            : preview || (conversation.phase === 'working' ? t('调度 Agent 正在处理') : t('打开对话'))}
        </Text>
        {variant === 'recent' || action ? <View style={[styles.rowTitleLine, stackMetadata && styles.stackedTitle]}>
          {variant === 'recent' ? <Text numberOfLines={1} ellipsizeMode="middle" style={[styles.deviceMeta, { flexShrink: 1, color: colors.muted }]}>{device.name}{!stackMetadata && deviceStatus ? ` · ${deviceStatus}` : ''}</Text> : null}
          {action ? <Text style={[styles.actionText, { color: colors.accent }]}>{action}</Text> : null}
        </View> : null}
      </View>
      {variant === 'contact' ? <Glyph name="chevron-forward" color={colors.muted} size={17} /> : null}
    </Pressable>
  );
}

function RecentActions({ open, item, pinned, togglePin, unread, toggleRead, requestClose, dismiss, colors }: {
  open: boolean; item?: OwnedConversation; pinned: boolean; togglePin?: () => void; requestClose: () => void;
  dismiss: () => void; colors: MobileColors; unread: boolean; toggleRead?: () => void;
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
          {toggleRead ? <Button colors={colors} testID="recent-mark" kind="secondary" icon={unread ? 'mail-open-outline' : 'mail-unread-outline'}
            label={unread ? t('标为已读') : t('标为未读')} onPress={toggleRead} /> : null}
          <Button colors={colors} testID="recent-close" kind="secondary" icon="close-outline" label={t('从最近对话移除')} onPress={requestClose} />
        </Animated.View>
      </Animated.View>
    </Modal>
  );
}

export function Recent({ backToTop, model, colors, open, pair, contacts, settings, search, tasks, lockPager, active = true, bottomClearance = 0 }: {
  model: MobileModel; colors: MobileColors; open: (ref: MobileThreadRef) => void; pair: () => void; contacts: () => void; settings: () => void;
  search?: () => void; tasks?: { count: number; phoneCount: number; open: () => void }; lockPager?: (lock: boolean) => void;
  backToTop?: Ref<() => void>; active?: boolean; bottomClearance?: number;
}) {
  const { width, fontScale } = useWindowDimensions();
  const list = useRef<FlatList<OwnedConversation>>(null);
  const reduced = useMobileReducedMotion();
  useImperativeHandle(backToTop, () => () => list.current?.scrollToOffset({ offset: 0, animated: !reduced }), [reduced]);
  const [removed, setRemoved] = useTemporaryNotice<{ undo: () => Promise<void> }>(6500);
  const stackMetadata = width <= 420 && fontScale >= 1.4;
  const heading = useCompactHeading();
  const [revealed, reveal] = useState<string>();
  if (!active && revealed) reveal(undefined);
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
  const menuOpen = active && !!menu?.open && recent.some(item => rowKey(item) === rowKey(menu.item) &&
    item.device.mediaVersion === menu.item.device.mediaVersion);

  function dismissMenu() {
    reveal(undefined);
    setMenu(current => current ? { ...current, open: false } : current);
  }

  function pin(item: OwnedConversation) {
    dismissMenu();
    void model.setRecentPinned?.(openTarget(item), !pinned.has(rowKey(item))).catch((error: unknown) => {
      Alert.alert(t('无法更新置顶'), errorText(error, t('请稍后重试。')));
    });
  }

  function mark(item: OwnedConversation) {
    dismissMenu();
    void model.setRecentUnread?.(openTarget(item), !unread.has(rowKey(item))).catch((error: unknown) => {
      Alert.alert(t('无法更新已读状态'), errorText(error, t('请稍后重试。')));
    });
  }

  const actions = <View style={styles.headingActions}>
    {search && <IconButton colors={colors} label={t('搜索会话')} icon="search-outline" testID="open-search" onPress={search} />}
    <IconButton colors={colors} label={t('设置')} icon="settings-outline" testID="open-settings" onPress={settings} />
  </View>;

  function removeFromRecents(item: OwnedConversation) {
    dismissMenu();
    void model.removeRecent(openTarget(item)).then(undo => {
      if (undo) setRemoved({ undo });
    }).catch((error: unknown) => {
      Alert.alert(t('无法从最近对话移除'), errorText(error, t('请稍后重试。')));
    });
  }

  return (
    <View style={layout.fill}>
      <FlatList
      ref={list}
      key="recent"
      testID="recent-feed"
      scrollEventThrottle={64} onScroll={event => heading.scroll(event.nativeEvent.contentOffset.y)}
      onScrollBeginDrag={() => reveal(undefined)}
      overScrollMode="never"
      style={layout.fill}
      contentContainerStyle={[styles.content, { paddingBottom: contentPaddingBottom + bottomClearance }]}
      scrollIndicatorInsets={{ bottom: bottomClearance }}
      data={recent}
      keyExtractor={rowKey}
      refreshControl={refreshControl(model, colors)}
      ListHeaderComponent={<View>
        <View onLayout={event => heading.measure(event.nativeEvent.layout.height)} accessibilityElementsHidden={heading.compact}
          importantForAccessibility={heading.compact ? 'no-hide-descendants' : 'auto'}>
          <PageHeading colors={colors} title={t('最近对话')} detail={model.devices.length ? t('{{n}} 台设备在线', { n: onlineCount }) : t('跨设备的调度对话')}
            action={actions} />
        </View>
        {tasks?.count ? <Pressable accessibilityRole="button" testID="quick-tasks" onPress={tasks.open}
          style={({ pressed }) => [styles.taskShortcut, { backgroundColor: pressed ? colors.pressed : colors.raised }]}>
          <Glyph name="checkmark-circle-outline" color={colors.text} size={19} />
          <Text style={[styles.flexText, styles.rowDetail, styles.draftLabel, { color: colors.text }]}>{t('{{n}} 项等你处理', { n: tasks.count })}</Text>
          {tasks.phoneCount !== tasks.count ? <Text style={[styles.rowDetail, { color: colors.muted }]}>{t('手机可办 {{n}} 项', { n: tasks.phoneCount })}</Text> : null}
          <Glyph name="chevron-forward" color={colors.muted} size={15} />
        </Pressable> : null}
      </View>}
      ListEmptyComponent={<EmptyState
        colors={colors} icon="chatbubbles-outline"
        title={model.ready ? (model.devices.length ? t('还没有最近对话') : t('添加第一台设备')) : t('正在加载设备')}
        detail={model.ready ? (model.devices.length ? t('从工作区打开调度 Agent，开始对话。') : t('在桌面 Muster 的远程访问设置中生成配对链接。')) : t('正在读取此手机的配对记录。')}
        action={model.ready ? <Button colors={colors} icon={model.devices.length ? 'folder-outline' : 'add-outline'}
          label={model.devices.length ? t('打开工作区') : t('添加设备')} onPress={model.devices.length ? contacts : pair} testID={model.devices.length ? 'open-contacts' : 'add-first-device'} /> : undefined}
      />}
      renderItem={({ item }) => {
        const key = rowKey(item);
        const id = `${item.device.id}-${item.conversation.target.kind}-${item.conversation.target.id}`;
        const pinnedRow = pinned.has(key);
        const unreadRow = unread.has(key);
        const identity = key + '-' + item.device.mediaVersion;
        return <SwipeActions colors={colors} id={id} title={item.conversation.title || item.conversation.workspaceName}
          device={item.device.name} open={revealed === identity} reveal={value => reveal(value ? identity : undefined)}
          lock={lockPager} pinned={pinnedRow} unread={unreadRow} remove={() => removeFromRecents(item)}
          pin={model.setRecentPinned ? () => pin(item) : undefined} mark={model.setRecentUnread ? () => mark(item) : undefined}>
          <ConversationRow colors={colors} item={item} variant="recent" open={() => revealed ? reveal(undefined) : open(openTarget(item))}
            draft={draftLabel(model, openTarget(item))} loadAvatar={model.loadWorkspaceAvatar}
            actions={() => { feedback('menu'); reveal(undefined); setMenu({ item, open: true }); }}
            pinned={pinnedRow} unread={unreadRow} stackMetadata={stackMetadata} />
        </SwipeActions>;
      }}
      ItemSeparatorComponent={ListGap}
      />
      <CompactHeading visible={heading.compact} title={t('最近对话')} colors={colors} actions={actions} />
      <MotionPanel open={!!removed} style={[styles.undoPosition, { bottom: bottomClearance + 8 }]}>
        <View style={[styles.undoBar, layout.floating, layout.hairline, { backgroundColor: colors.page, borderColor: colors.line }]}>
          <Text accessibilityLiveRegion="polite" style={[styles.rowDetail, styles.flexText, { color: colors.text }]}>{t('已移除，记录仍保留')}</Text>
          <Button colors={colors} kind="secondary" label={t('撤销')} testID="recent-undo" onPress={() => {
            setRemoved(undefined);
            void removed?.undo().catch(error => Alert.alert(t('无法恢复最近对话'), errorText(error, t('请稍后重试。'))));
          }} />
        </View>
      </MotionPanel>
      <RecentActions open={menuOpen} item={menu?.item} pinned={menuPinned} colors={colors} dismiss={dismissMenu}
        requestClose={() => { if (menu) removeFromRecents(menu.item); }}
        unread={!!menu && unread.has(rowKey(menu.item))}
        toggleRead={menu && model.setRecentUnread ? () => mark(menu.item) : undefined}
        togglePin={menu && model.setRecentPinned ? () => pin(menu.item) : undefined} />
    </View>
  );
}

function ListGap() { return <View style={styles.gap} />; }

export function Contacts({ backToTop, model, colors, pair, open, deviceDetails, lockScreen, bottomClearance = 0 }: {
  model: MobileModel; colors: MobileColors; pair: () => void; open: (ref: MobileThreadRef) => void; deviceDetails: (id: string) => void;
  lockScreen?: { running: boolean; open: () => void };
  backToTop?: Ref<() => void>; bottomClearance?: number;
}) {
  const heading = useCompactHeading();
  const list = useRef<FlatList<MobileDevice>>(null);
  const reduced = useMobileReducedMotion();
  useImperativeHandle(backToTop, () => () => list.current?.scrollToOffset({ offset: 0, animated: !reduced }), [reduced]);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const agentCount = model.devices.reduce((total, device) => total + device.agents.length, 0);
  const lockScreenStatus = lockScreen?.running ? t('已开启') : t('未开启');
  const add = model.devices.length ? <Button colors={colors} kind="secondary" icon="add-outline" label={t('添加设备')} onPress={pair} testID="add-device" /> : undefined;
  return (
    <View style={layout.fill}>
    <FlatList
      ref={list}
      key="contacts"
      scrollEventThrottle={64} onScroll={event => heading.scroll(event.nativeEvent.contentOffset.y)}
      testID="contacts-feed"
      overScrollMode="never"
      style={layout.fill}
      contentContainerStyle={[styles.content, { paddingBottom: contentPaddingBottom + bottomClearance }]}
      scrollIndicatorInsets={{ bottom: bottomClearance }}
      data={model.devices}
      keyExtractor={(device) => device.id}
      refreshControl={refreshControl(model, colors)}
      ListHeaderComponent={<View>
        <View onLayout={event => heading.measure(event.nativeEvent.layout.height)} accessibilityElementsHidden={heading.compact}
          importantForAccessibility={heading.compact ? 'no-hide-descendants' : 'auto'}>
        <PageHeading colors={colors} title={t('工作区')} detail={model.devices.length ? [t('{{n}} 位调度 Agent', { n: agentCount }), t('{{n}} 台设备', { n: model.devices.length })].join(' · ') : t('按设备查看工作区')}
          action={add} />
        </View>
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
            {device.agents.length > 1 ? <Pressable testID={`toggle-workspaces-${device.id}`} accessibilityRole="button"
              accessibilityState={{ expanded: !collapsed.includes(device.id) }} accessibilityLabel={t('{{name}} 的工作区', { name: device.name })}
              onPress={() => setCollapsed(ids => ids.includes(device.id) ? ids.filter(id => id !== device.id) : [...ids, device.id])}
              style={({ pressed }) => [styles.workspaceToggle, pressed && { backgroundColor: colors.pressed }]}>
              <Text style={[styles.rowDetail, { color: colors.secondary }]}>{t('{{n}} 位调度 Agent', { n: device.agents.length })}</Text>
              <Glyph name={collapsed.includes(device.id) ? 'chevron-down' : 'chevron-up'} color={colors.secondary} size={17} />
            </Pressable> : null}
            {device.agents.length > 1 && collapsed.includes(device.id) ? null : device.agents.length ? device.agents.map((conversation) => (
              <ConversationRow key={`${device.id}/${conversation.target.id}`} item={{ device, conversation }} colors={colors} variant="contact" draft={draftLabel(model, openTarget({ device, conversation }))} open={() => open(openTarget({ device, conversation }))} loadAvatar={model.loadWorkspaceAvatar} />
            )) : (
              <Text style={[styles.emptyDevice, { color: colors.muted }]}>{device.state === 'online' ? t('这台设备还没有调度 Agent。') : t('设备连接后显示调度 Agent。')}</Text>
            )}
          </View>
        );
      }}
      ItemSeparatorComponent={DeviceGap}
    />
    <CompactHeading visible={heading.compact} title={t('工作区')} colors={colors} actions={add} />
    </View>
  );
}

function DeviceGap() { return <View style={styles.deviceGap} />; }

function TaskDeadline({ until, colors }: { until: number; colors: MobileColors }) {
  const seconds = useSyncExternalStore(notify => {
    const ms = until - Date.now();
    if (ms <= 0) return () => {};
    const timer = setTimeout(notify, (ms - 1) % (ms <= 60_000 ? 1000 : 60_000) + 2);
    return () => clearTimeout(timer);
  }, () => Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  const label = seconds === 0 ? t('已到期') : seconds <= 60 ? t('剩余 {{n}} 秒', { n: seconds }) :
    seconds <= 3600 ? t('剩余 {{n}} 分钟', { n: Math.ceil(seconds / 60) }) : t('剩余 {{n}} 小时', { n: Math.ceil(seconds / 3600) });
  return <Text style={[styles.meta, styles.draftLabel, { color: colors.accent }]}>{label}</Text>;
}

function BoardCard({ item, colors, open }: { item: OwnedConversation; colors: MobileColors; open: () => void }) {
  const { conversation, device } = item;
  const board = mobileBoardItem(conversation);
  const rowPress = useRowPress(open);
  const { fontScale, width } = useWindowDimensions();
  const stack = width / fontScale < 300;
  const tone = boardTone(board);
  const label = t(boardStateText[board.state]);
  const time = formatConversationTime(board.since);
  const deadline = board.group === 'needsYou' ? board.deadlineAt : undefined;
  const title = useMarkdownPreview(conversation.title, colors);
  const preview = useMarkdownPreview(boardPreview(conversation, board), colors);
  const offline = device.state === 'online' ? '' : device.syncedAt
    ? t('上次同步 {{time}}', { time: formatConversationTime(device.syncedAt) }) : t(connectionPresentation[device.state].label);
  return (
    <Pressable testID={(conversation.target.kind === 'agent' ? 'board-agent-' : 'worker-') + device.id + '-' + conversation.target.id} accessibilityRole="button" {...rowPress}
      accessibilityLabel={[title.label, label, device.name, preview.label, offline,
        deadline && t('到期时间 {{time}}', { time: formatExactTime(deadline) })].filter(Boolean).join(t('，'))}
      style={({ pressed }) => [styles.boardCard, layout.hairline, { backgroundColor: pressed ? colors.pressed : colors.page, borderColor: colors.line }]}>
      <View style={[styles.boardCardHeader, stack && { flexDirection: 'column', alignItems: 'flex-start' }]}>
        <Text style={[styles.rowTitle, { color: colors.text }]} numberOfLines={2}>{title.content}</Text>
        <Pill label={label} colors={colors} tone={tone === 'waiting' || tone === 'error' ? 'attention' : tone === 'active' || tone === 'done' ? 'active' : 'plain'} />
      </View>
      {preview.label ? <Text style={[styles.boardPreview, { color: colors.secondary }]} numberOfLines={1} ellipsizeMode="tail">{preview.content}</Text> : null}
      <View style={styles.boardMeta}>
        <Glyph name="desktop-outline" color={colors.muted} size={14} />
        <Text style={[styles.rowDetail, styles.flexText, { color: colors.muted }]} ellipsizeMode="middle" numberOfLines={1}>{[device.name, title.label !== conversation.workspaceName && conversation.workspaceName, offline].filter(Boolean).join(' · ')}</Text>
        {deadline ? <TaskDeadline until={deadline} colors={colors} /> : time ? <Text style={[styles.meta, { color: colors.muted }]} numberOfLines={1}>{time}</Text> : null}
      </View>
    </Pressable>
  );
}

function BoardFilters({ colors, filter, selectFilter, countOf, overviewCount }: {
  colors: MobileColors; filter: BoardFilter; selectFilter: (group: BoardFilter) => void;
  countOf: (group: BoardGroup) => number; overviewCount: number;
}) {
  const bar = useRef<ScrollView>(null);
  const viewport = useRef(0);
  const positions = useRef(new Map<BoardFilter, { x: number; width: number }>());
  function reveal() {
    const box = positions.current.get(filter);
    if (box && viewport.current > 0) {
      bar.current?.scrollTo({ x: Math.max(0, box.x - (viewport.current - box.width) / 2), animated: false });
    }
  }
  useLayoutEffect(reveal, [filter]);
  return <ScrollView horizontal ref={bar} testID="board-filters"
    onLayout={event => { viewport.current = event.nativeEvent.layout.width; reveal(); }}
    nestedScrollEnabled overScrollMode="never" bounces={false} showsHorizontalScrollIndicator={false}
    contentContainerStyle={styles.filters}>
    {filters.filter(group => group === 'all' || overview.has(group) || group === filter || countOf(group)).map((group) => {
      const active = group === filter;
      const name = group === 'all' ? t('工作概览') : t(boardGroupText[group]);
      const count = group === 'all' ? overviewCount : countOf(group);
      return (
        <Pressable key={group} testID={`board-filter-${group === 'needsYou' ? 'needs_you' : group}`} onLayout={({ nativeEvent }) => {
          positions.current.set(group, nativeEvent.layout);
          if (active) reveal();
        }} onPress={() => selectFilter(group)} accessibilityRole="button"
          accessibilityState={{ selected: active }} accessibilityLabel={[name, group === 'needsYou' || group === 'all' ? t('{{n}} 项', { n: count }) : t('{{n}} 个会话', { n: count })].join(t('，'))}
          style={({ pressed }) => [styles.filter, { borderColor: active ? colors.accent : 'transparent', backgroundColor: active ? colors.tint : pressed ? colors.pressed : colors.raised }]}
        >
          <Text style={[styles.filterText, { color: active ? colors.accent : colors.secondary }]}>{name} {count}</Text>
        </Pressable>
      );
    })}
  </ScrollView>;
}

export function Board({ now = Date.now(), backToTop, showPending, model, colors, open, pair, filter, selectFilter, active = true, bottomClearance = 0 }: {
  model: MobileModel; colors: MobileColors; open: (ref: MobileThreadRef) => void; pair: () => void;
  now?: number; backToTop?: Ref<() => void>; showPending?: Ref<() => void>; filter: BoardFilter; selectFilter: (phase: BoardFilter) => void; active?: boolean; bottomClearance?: number;
}) {
  const list = useRef<SectionList<OwnedConversation, { group: BoardGroup }>>(null);
  const reduced = useMobileReducedMotion();
  const [showAllResults, setShowAllResults] = useState(false);
  const [compact, setCompact] = useState(false);
  const headingHeight = useRef(0);
  const anchorY = useRef(0);
  function scrollToTop(animated: boolean) {
    list.current?.getScrollResponder()?.scrollTo({ y: 0, animated });
    setCompact(false);
  }
  useImperativeHandle(backToTop, () => () => scrollToTop(!reduced), [reduced]);
  const [scopeOpen, setScopeOpen] = useState(false);
  const [selection, setSelection] = useState(emptyBoardScope);
  useImperativeHandle(showPending, () => () => {
    setSelection(emptyBoardScope);
    scrollToTop(false);
    selectFilter('needsYou');
  });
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
  const queues = useMemo(() => model.devices.flatMap(device => device.agents.flatMap(agent => {
    const q = agent.boardQueue;
    if (!q || (scope.deviceIds.length && !scope.deviceIds.includes(device.id)) ||
        (scope.workspaceKeys.length && !scope.workspaceKeys.includes(boardWorkspaceKey(device.id, agent.workspaceId)))) return [];
    return [{ device, agent, q }];
  })), [model.devices, scope]);
  const inQueue = queues.reduce((sum, { q }) => sum + q.queued + q.starting, 0);
  const byGroup = useMemo(() => {
    const grouped = new Map<BoardGroup, OwnedConversation[]>(boardGroups.map((group) => [group, []]));
    for (const item of scoped) {
      const board = mobileBoardItem(item.conversation);
      const { group } = board;
      const expired = board.deadlineAt !== undefined && board.deadlineAt <= now;
      // The host may not have sent the next snapshot yet. Keep expired
      // conversations findable without offering them as actionable requests.
      if (group === 'needsYou' && (expired || board.archived || item.conversation.archived || item.device.state === 'revoked')) {
        grouped.get(board.archived || item.conversation.archived ? 'archived' : 'other')?.push(item);
        continue;
      }
      grouped.get(group)?.push(item);
      if (item.conversation.archived && group !== 'archived') grouped.get('archived')?.push(item);
    }
    for (const rows of grouped.values()) rows.sort((a, b) => compareTasks(a, b, now));
    return grouped;
  }, [scoped, now]);
  const pending = pendingCount(byGroup.get('needsYou') ?? []);
  const countOf = (g: BoardGroup) => g === 'needsYou' ? pending : (byGroup.get(g)?.length ?? 0) + (g === 'working' ? inQueue : 0);
  const overviewCount = countOf('needsYou') + countOf('working') + countOf('done') + countOf('attention');
  const sections = boardGroups.flatMap((group) => {
    const rows = byGroup.get(group) ?? [];
    const data = filter === 'all' && group === 'done' && !showAllResults ? rows.slice(0, 5) : rows;
    return countOf(group) && (filter === 'all' ? overview.has(group) : filter === group) ? [{ group, key: group, data }] : [];
  });
  const exception = byGroup.get('attention')?.[0];
  const clear = model.ready && model.devices.length > 0 && !scopeCount && filter === 'needsYou';
  const offline = model.devices.some(device => device.state !== 'online');
  function changeFilter(group: BoardFilter) {
    scrollToTop(false);
    selectFilter(group);
  }
  const filterBar = all.length || inQueue ? <BoardFilters colors={colors} filter={filter} selectFilter={changeFilter}
    countOf={countOf} overviewCount={overviewCount} /> : null;
  return (
    <View style={layout.fill}>
      <SectionList
        ref={list}
        key="board"
        scrollEventThrottle={64}
        onScroll={({ nativeEvent }) => {
          const y = nativeEvent.contentOffset.y;
          if (y <= headingHeight.current || y > anchorY.current + 12) setCompact(false);
          else if (y < anchorY.current - 12) setCompact(true);
          if (Math.abs(y - anchorY.current) > 12) anchorY.current = y;
        }}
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
          <View onLayout={event => { headingHeight.current = event.nativeEvent.layout.height; }}>
            <PageHeading colors={colors} title={t('全局看板')} detail={model.devices.length
              ? [t('{{n}} 个会话', { n: scoped.length }), t('{{n}} 台设备', { n: deviceCount })].join(' · ') : t('汇总配对设备的会话')}
              action={options.devices.length ? <BoardScopeButton colors={colors} count={scopeCount} open={() => setScopeOpen(true)} /> : undefined} />
            <View accessibilityElementsHidden={compact} importantForAccessibility={compact ? 'no-hide-descendants' : 'auto'}>
              {filterBar}
            </View>
            {filter === 'all' && exception && <Pressable accessibilityRole="button" testID="board-attention"
              style={styles.sectionHeading} onPress={() => changeFilter('attention')}>
              <Glyph name="warning-outline" size={17} color={colors.accent} />
              <Text style={[styles.rowDetail, styles.flexText, { color: colors.text }]} numberOfLines={1}>
                {t('{{n}} 项需核对', { n: countOf('attention') })} · {t(boardStateText[mobileBoardItem(exception.conversation).state])} · {exception.conversation.title}
              </Text>
              <Glyph name="chevron-forward" color={colors.muted} size={17} />
            </Pressable>}
          </View>
        }
        ListEmptyComponent={filter === 'all' && exception ? null : <Animated.View style={filterMotion}>
          <EmptyState colors={colors} icon={clear ? 'checkmark-circle-outline' : 'grid-outline'}
            title={clear ? t('当前没有待办') : model.ready ? (model.devices.length ? t('没有匹配的会话') : t('先连接一台设备')) : t('正在加载会话')}
            detail={clear ? (offline ? t('部分设备未连接，重新连接后会更新待办。') : t('有新请求时会显示在这里。'))
              : model.ready ? (model.devices.length ? (scopeCount ? t('调整设备、工作区或状态筛选，查看其他会话。')
              : filter === 'all' ? t('有活动的调度对话和工作会话会出现在这里。') : t('切换状态查看其他会话。'))
              : t('配对后就可以查看设备上的对话和会话。')) : t('正在读取此手机的配对记录。')}
            action={model.ready && !model.devices.length ? <Button colors={colors} label={t('添加设备')} icon="add-outline" onPress={pair} />
              : model.ready && (scopeCount || filter !== 'all') ? <Button colors={colors} label={t('查看工作概览')} kind="secondary"
                onPress={() => { setSelection(emptyBoardScope); changeFilter('all'); }} /> : undefined} />
        </Animated.View>}
        renderSectionHeader={({ section: { group } }) => {
          const state = groupStyle[group];
          const palette = toneColors(colors, state.tone);
          return (
            <Animated.View style={filterMotion}>
              <View style={styles.sectionHeading}>
                <View style={[styles.sectionIcon, { backgroundColor: palette.fill }]}>
                  <Glyph name={state.icon} size={17} color={palette.text} />
                </View>
                <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.text }]}>{t(boardGroupText[group])}</Text>
                <Text style={[styles.sectionCount, { color: colors.muted }]}>{countOf(group)}</Text>
              </View>
              {group === 'working' && queues.map(({ q, device, agent }) => <Text key={boardWorkspaceKey(device.id, q.workspaceId)}
                style={[styles.rowDetail, { color: colors.secondary }]}>
                {[device.name, agent.workspaceName, q.queued ? t('{{n}} 项排队中', { n: q.queued }) : '',
                  q.starting ? t('{{n}} 项启动中', { n: q.starting }) : ''].filter(Boolean).join(' · ')}
              </Text>)}
            </Animated.View>
          );
        }}
        renderSectionFooter={({ section: { group, data } }) => group === 'done' && data.length < countOf('done')
          ? <Pressable accessibilityRole="button" testID="board-expand-results" style={styles.sectionHeading} onPress={() => setShowAllResults(true)}>
            <Text style={[styles.rowDetail, { color: colors.accent }]}>{t('查看全部 {{n}} 项结果', { n: countOf('done') })}</Text>
          </Pressable> : null}
        renderItem={({ item }) => <Animated.View style={filterMotion}>
          <BoardCard item={item} colors={colors} open={() => open(openTarget(item))} />
        </Animated.View>}
        ItemSeparatorComponent={ListGap}
      />
      <MotionPanel open={compact && !!filterBar} style={[styles.compactBar, { backgroundColor: colors.surface }]}>
        {filterBar}
      </MotionPanel>
      <BoardScopeDialog open={active && scopeOpen} dismiss={() => setScopeOpen(false)} options={options}
        scope={scope} choose={next => {
          scrollToTop(false);
          setShowAllResults(false);
          setSelection(reconcileBoardScope(next, options));
        }} colors={colors} />
    </View>
  );
}

const styles = StyleSheet.create({
  draftLabel: { fontWeight: '700' },
  taskShortcut: { flexDirection: 'row', alignItems: 'center', minHeight: 46, marginBottom: 9, gap: 7, borderRadius: 15, paddingHorizontal: 13, paddingVertical: 7 },
  headingActions: { flexDirection: 'row', gap: 7 },
  compactTitle: { minHeight: 50, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 6 },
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
  actionText: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
  workspaceToggle: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 13 },
  undoPosition: { position: 'absolute', left: 18, right: 18 },
  undoBar: { paddingHorizontal: 14, paddingVertical: 6, gap: 8, borderRadius: 16, flexDirection: 'row', alignItems: 'center' },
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
  tabCount: { position: 'absolute', minWidth: 18, minHeight: 18, paddingHorizontal: 4, borderRadius: 12, borderWidth: 1, left: 16, top: -5, alignItems: 'center', justifyContent: 'center' },
  tabCountText: { fontSize: 10, fontWeight: '700', fontVariant: ['tabular-nums'] },
  tabText: { fontSize: 11, lineHeight: 15, fontWeight: '600', textAlign: 'center' },
  filters: { gap: 7, paddingBottom: 8 },
  compactBar: { position: 'absolute', top: 0, left: 0, right: 0, paddingTop: 6, paddingHorizontal: 20 },
  filter: { borderWidth: 1, minHeight: 44, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 15, justifyContent: 'center' },
  filterText: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  sectionHeading: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingTop: 14, paddingBottom: 9, gap: 8 },
  sectionIcon: { width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  sectionTitle: { fontSize: 16, lineHeight: 21, fontWeight: '700' },
  sectionCount: { fontSize: 13, lineHeight: 18, fontVariant: ['tabular-nums'] },
  boardCard: { minHeight: 75, justifyContent: 'center', gap: 6, borderRadius: 17, paddingHorizontal: 14, paddingVertical: 10 },
  boardCardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  boardPreview: { fontSize: 14, lineHeight: 20 },
  boardMeta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
});
