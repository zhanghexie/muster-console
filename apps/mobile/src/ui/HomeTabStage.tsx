import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, AppState, I18nManager, Platform, ScrollView, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { tabOrder, type MobileTab } from './Home';
import { useMobileReducedMotion } from './motion';

const reversedTabOrder = [...tabOrder].reverse();
const lastIndex = tabOrder.length - 1;
const androidFlickMinDistance = 16;
const androidFlickMinSpeed = 0.5;

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
type Navigation = (position: Animated.AnimatedInterpolation<number>, select: (tab: MobileTab) => void) => ReactNode;

export function HomeTabStage({ selected, enabled, select, pages, renderNavigation }: {
  selected: MobileTab;
  enabled: boolean;
  select: (tab: MobileTab) => void;
  pages: Record<MobileTab, ReactNode>;
  renderNavigation: Navigation;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const width = Math.max(1, measuredWidth || windowWidth);
  const rtl = I18nManager.isRTL;
  const order = rtl ? reversedTabOrder : tabOrder;
  const index = order.indexOf(selected);
  const reduced = useMobileReducedMotion();
  const pager = useRef<ScrollView>(null);
  const [contentOffset] = useState(() => ({ x: width * index, y: 0 }));
  const [offset] = useState(() => new Animated.Value(contentOffset.x));
  const dragging = useRef(false);
  const awaitingMomentum = useRef<number | null>(null);
  const anchor = useRef({ width, index, enabled, reduced });

  // Scroll events feed the indicator entirely on the native animation graph.
  const handleScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }],
    { useNativeDriver: true }), [offset]);
  const position = useMemo(() => offset.interpolate({ inputRange: [0, width * lastIndex],
    outputRange: rtl ? [lastIndex, 0] : [0, lastIndex], extrapolate: 'clamp' }), [offset, rtl, width]);

  const goTo = useCallback((nextIndex: number, animated: boolean) => {
    awaitingMomentum.current = null;
    const x = nextIndex * width;
    if (!animated) offset.setValue(x);
    pager.current?.scrollTo({ x, animated });
  }, [offset, width]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const reset = () => {
      dragging.current = false;
      goTo(index, false);
    };
    const change = AppState.addEventListener('change', state => { if (state !== 'active') reset(); });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', reset) : undefined;
    return () => { change.remove(); blur?.remove(); };
  }, [enabled, goTo, index]);

  useLayoutEffect(() => {
    const previous = anchor.current;
    anchor.current = { width, index, enabled, reduced };
    if (previous.width === width && previous.index === index && previous.enabled === enabled && previous.reduced === reduced) return;
    dragging.current = false;
    // Selection caused by an Android flick must not interrupt native paging momentum.
    if (awaitingMomentum.current === index && previous.index !== index && previous.width === width &&
      previous.enabled && enabled && previous.reduced === reduced && !reduced) return;
    goTo(index, previous.width === width && previous.index !== index && previous.enabled && enabled && !reduced);
  }, [enabled, goTo, index, reduced, width]);

  function choose(tab: MobileTab) {
    const wasAwaitingMomentum = awaitingMomentum.current !== null;
    awaitingMomentum.current = null;
    if (tab === selected && (dragging.current || wasAwaitingMomentum)) goTo(index, !reduced);
    dragging.current = false;
    select(tab);
  }

  function cancelDrag() {
    if (!dragging.current) return;
    dragging.current = false;
    goTo(index, !reduced);
  }

  function endDrag({ nativeEvent }: ScrollEvent) {
    if (!enabled || !dragging.current) return;
    dragging.current = false;
    const delta = nativeEvent.contentOffset.x - index * width;
    const direction = Math.sign(delta);
    const distance = Math.abs(delta);
    const android = Platform.OS === 'android';
    const dragThreshold = android ? Math.min(48, width * 0.15) : Math.min(96, width * 0.25);
    const velocity = nativeEvent.velocity;
    // Android reports finger velocity in dp/ms, opposite to the content offset.
    const flick = android && velocity && distance >= androidFlickMinDistance &&
      -velocity.x * direction >= androidFlickMinSpeed && Math.abs(velocity.x) > Math.abs(velocity.y);
    const next = distance >= dragThreshold || flick
      ? Math.max(0, Math.min(lastIndex, index + direction)) : index;
    if (next === index) goTo(index, !reduced);
    else {
      if (flick && !reduced) awaitingMomentum.current = next;
      select(order[next]);
    }
  }

  function endMomentum({ nativeEvent }: ScrollEvent) {
    if (awaitingMomentum.current === null) return;
    awaitingMomentum.current = null;
    if (Math.round(nativeEvent.contentOffset.x / width) !== index) goTo(index, !reduced);
  }

  return <View style={styles.stage} onLayout={event => setMeasuredWidth(event.nativeEvent.layout.width)} testID="home-tab-stage">
    <Animated.ScrollView ref={pager} testID="home-tab-pager" horizontal pagingEnabled directionalLockEnabled nestedScrollEnabled
      scrollEnabled={enabled} bounces={false} overScrollMode="never" showsHorizontalScrollIndicator={false}
      automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" scrollsToTop={false}
      scrollEventThrottle={16} onScroll={handleScroll} contentOffset={contentOffset}
      onScrollBeginDrag={() => { awaitingMomentum.current = null; dragging.current = enabled; }}
      onScrollEndDrag={endDrag} onMomentumScrollEnd={endMomentum}
      onTouchCancel={Platform.OS === 'ios' ? cancelDrag : undefined} style={styles.pager}>
      {order.map(tab => <View key={tab} pointerEvents={tab === selected ? 'auto' : 'none'}
        accessibilityElementsHidden={tab !== selected} importantForAccessibility={tab === selected ? 'auto' : 'no-hide-descendants'}
        style={{ width, direction: rtl ? 'rtl' : 'ltr' }}>
        {pages[tab]}
      </View>)}
    </Animated.ScrollView>
    {renderNavigation(position, choose)}
  </View>;
}

const styles = StyleSheet.create({
  stage: { flex: 1 },
  pager: { flex: 1, direction: 'ltr' },
});
