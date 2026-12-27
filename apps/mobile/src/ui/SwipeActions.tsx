import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { t } from '../i18n';
import { Glyph, type IconName } from './Primitives';
import { feedback } from './haptics';
import { SwipeBoundary, nativeSwipeBoundary } from './SwipeBoundary';
import { useMobilePresence } from './motion';
import type { MobileColors } from './theme';

const trailingWidth = 82;
const pageInset = 20;

type Action = { label: string; icon: IconName; test: string; run: () => void };

export function SwipeActions({ children, colors, id, title, device, open, reveal, lock: lockPage, pinned, unread, pin, mark, remove }: {
  children: ReactNode; colors: MobileColors; id: string; title: string; device: string; open: boolean; reveal: (visible: boolean) => void;
  lock?: (active: boolean) => void; pinned: boolean; unread: boolean; pin?: () => void; mark?: () => void; remove: () => void;
}) {
  const lock = nativeSwipeBoundary ? undefined : lockPage;
  const { width } = useWindowDimensions();
  const start = useRef<{ x: number; y: number; claimed?: boolean } | undefined>(undefined);
  const actions: Action[] = [];
  if (pin) actions.push({ label: pinned ? t('取消置顶') : t('置顶'), icon: pinned ? 'pin' : 'pin-outline', test: 'pin', run: pin });
  if (mark) actions.push({ label: unread ? t('标为已读') : t('标为未读'), icon: unread ? 'mail-open-outline' : 'mail-unread-outline', test: 'mark', run: mark });
  actions.push({ label: t('从最近对话移除'), icon: 'remove-circle-outline', test: 'remove', run: remove });
  const distance = actions.length * 56 + 6;
  const { mounted, offset, progress } = useMobilePresence(open, { kind: 'menu', from: distance });
  useLayoutEffect(() => () => { if (start.current) lock?.(false); }, [lock]);
  function cancel() {
    if (start.current) lock?.(false);
    start.current = undefined;
  }
  function begin({ nativeEvent: event }: GestureResponderEvent) {
    // Reserve the trailing metadata column only. The list and the native
    // page gesture own all other starts, including diagonal scrolls.
    if (event.touches.length !== 1 || (!open && event.pageX < width - trailingWidth - pageInset)) return;
    start.current = { x: event.pageX, y: event.pageY };
    lock?.(true);
  }
  function move({ nativeEvent: event }: GestureResponderEvent) {
    const point = start.current;
    if (!point || point.claimed) return;
    const dx = event.pageX - point.x;
    const dy = Math.abs(event.pageY - point.y);
    if (event.touches.length !== 1 || dy > Math.max(9, Math.abs(dx) * 0.65)) { cancel(); return; }
    if (open ? dx > 24 : dx < -34) {
      point.claimed = true;
      if (!open) feedback('selection');
      reveal(!open);
    }
  }
  return <SwipeBoundary trailingWidth={open ? width : trailingWidth} style={styles.frame} testID={`swipe-${id}`} onTouchStart={begin} onTouchMove={move}
    onTouchEnd={cancel} onTouchCancel={cancel}>
    {mounted ? <Animated.View style={[styles.revealed, { opacity: progress, backgroundColor: colors.raised }]}
      pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open} importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}>
      <Pressable testID={`swipe-context-${id}`} accessibilityRole="button" accessibilityLabel={[title, device, t('收起')].join(t('，'))}
        onPress={() => reveal(false)} style={({ pressed }) => [styles.context, { backgroundColor: pressed ? colors.pressed : colors.page }]}>
        <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>{title}</Text>
        <Text style={[styles.device, { color: colors.muted }]} numberOfLines={1} ellipsizeMode="middle">{device}</Text>
      </Pressable>
      <View style={[styles.buttons, { width: distance }]}>
        {actions.map(({ test, label, run, icon }) => <Pressable key={test} testID={`swipe-${test}-${id}`}
          accessibilityRole="button" accessibilityLabel={label} onPress={run}
          style={({ pressed }) => [styles.action, { backgroundColor: pressed ? colors.pressed : test === 'remove' ? colors.action : colors.page }]}>
          {({ pressed }) => {
            const color = test === 'remove' && !pressed ? colors.onAction : colors.text;
            return <>
              <Glyph name={icon} size={20} color={color} />
              <Text style={[styles.caption, { color }]} maxFontSizeMultiplier={1.1} numberOfLines={2} adjustsFontSizeToFit>
                {test === 'remove' ? t('移除') : label}
              </Text>
            </>;
          }}
        </Pressable>)}
      </View>
    </Animated.View> : null}
    <Animated.View pointerEvents={open ? 'none' : 'auto'} accessibilityElementsHidden={open}
      importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}
      style={mounted && { opacity: Animated.subtract(1, progress), transform: [{ translateX: Animated.subtract(offset, distance) }] }}>
      {children}
    </Animated.View>
  </SwipeBoundary>;
}

const styles = StyleSheet.create({
  frame: { overflow: 'hidden', borderRadius: 17 },
  revealed: { ...StyleSheet.absoluteFill, flexDirection: 'row' },
  context: { flex: 1, justifyContent: 'center', borderRadius: 17, gap: 4, paddingHorizontal: 12 },
  title: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  device: { fontSize: 13, lineHeight: 17 },
  buttons: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center' },
  action: { width: 51, height: 66, gap: 4, borderRadius: 13, justifyContent: 'center', alignItems: 'center' },
  caption: { textAlign: 'center', fontSize: 11, lineHeight: 14, fontWeight: '600' },
});
