import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Animated, AppState, I18nManager, Platform, ScrollView, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { FrostedBackdrop, supportsFrostedBlur } from './FrostedSurface';
import { tabOrder, type MobileTab } from './Home';
import { mobilePagerSettleFallbackMs, useMobileReducedMotion } from './motion';

const reversedTabOrder = [...tabOrder].reverse();
const lastIndex = tabOrder.length - 1;

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
type Navigation = (position: Animated.AnimatedInterpolation<number>, select: (tab: MobileTab) => void, blurSuspended: boolean) => ReactNode;

export function HomeTabStage({ selected, enabled, select, pages, backdropRef, renderNavigation }: {
  selected: MobileTab;
  enabled: boolean;
  select: (tab: MobileTab) => void;
  pages: Record<MobileTab, ReactNode>;
  backdropRef?: RefObject<View | null>;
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
  const [blurSuspended, setBlurSuspended] = useState(false);
  const canBlur = supportsFrostedBlur();
  const dragging = useRef(false);
  const settle = useRef<{ x: number; timeout: ReturnType<typeof setTimeout> } | undefined>(undefined);
  const anchor = useRef({ width, index, enabled, reduced });

  // Scroll events feed the indicator entirely on the native animation graph.
  const handleScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }],
    { useNativeDriver: true }), [offset]);
  const position = useMemo(() => offset.interpolate({ inputRange: [0, width * lastIndex],
    outputRange: rtl ? [lastIndex, 0] : [0, lastIndex], extrapolate: 'clamp' }), [offset, rtl, width]);

  const clearSettle = useCallback(() => {
    if (settle.current) clearTimeout(settle.current.timeout);
    settle.current = undefined;
  }, []);

  useLayoutEffect(() => clearSettle, [clearSettle]);

  const goTo = useCallback((nextIndex: number, animated: boolean) => {
    const x = nextIndex * width;
    clearSettle();
    if (canBlur && animated) {
      setBlurSuspended(true);
      // Some native scrollTo paths don't emit a momentum event (for example, a drag aligned to a page).
      const timeout = setTimeout(() => {
        if (settle.current?.timeout !== timeout) return;
        settle.current = undefined;
        setBlurSuspended(false);
      }, mobilePagerSettleFallbackMs);
      settle.current = { x, timeout };
    } else setBlurSuspended(false);
    if (!animated) offset.setValue(x);
    pager.current?.scrollTo({ x, animated });
  }, [canBlur, clearSettle, offset, width]);

  useLayoutEffect(() => {
    if (!blurSuspended) return;
    const reset = () => {
      dragging.current = false;
      goTo(index, false);
    };
    const change = AppState.addEventListener('change', state => { if (state !== 'active') reset(); });
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', reset) : undefined;
    return () => { change.remove(); blur?.remove(); };
  }, [blurSuspended, goTo, index]);

  useLayoutEffect(() => {
    const previous = anchor.current;
    anchor.current = { width, index, enabled, reduced };
    if (previous.width === width && previous.index === index && previous.enabled === enabled && previous.reduced === reduced) return;
    dragging.current = false;
    goTo(index, previous.width === width && previous.index !== index && previous.enabled && enabled && !reduced);
  }, [enabled, goTo, index, reduced, width]);

  function choose(tab: MobileTab) {
    if (tab === selected && dragging.current) goTo(index, !reduced);
    dragging.current = false;
    select(tab);
  }

  function beginDrag() {
    if (!enabled) return;
    dragging.current = true;
    clearSettle();
    if (canBlur) setBlurSuspended(true);
  }

  function endMomentum({ nativeEvent }: ScrollEvent) {
    if (dragging.current || !settle.current || Math.abs(nativeEvent.contentOffset.x - settle.current.x) >= 1) return;
    clearSettle();
    setBlurSuspended(false);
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
    const next = Math.abs(delta) >= Math.min(96, width * 0.25)
      ? Math.max(0, Math.min(lastIndex, index + Math.sign(delta))) : index;
    // Use the same deliberate-drag threshold on both platforms. The position
    // and indicator stay on the native scroll graph while the chosen page settles.
    if (next === index) goTo(index, !reduced);
    else select(order[next]);
  }

  return <View style={styles.stage}>
    <FrostedBackdrop ref={backdropRef} style={styles.stage} onLayout={event => setMeasuredWidth(event.nativeEvent.layout.width)} testID="home-tab-stage">
      <Animated.ScrollView ref={pager} testID="home-tab-pager" horizontal pagingEnabled directionalLockEnabled nestedScrollEnabled
        scrollEnabled={enabled} bounces={false} overScrollMode="never" showsHorizontalScrollIndicator={false}
        automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" scrollsToTop={false}
        scrollEventThrottle={16} onScroll={handleScroll} contentOffset={contentOffset}
        onScrollBeginDrag={beginDrag} onScrollEndDrag={endDrag} onMomentumScrollEnd={endMomentum}
        onTouchCancel={Platform.OS === 'ios' ? cancelDrag : undefined} style={styles.pager}>
        {order.map(tab => <View key={tab} pointerEvents={tab === selected ? 'auto' : 'none'}
          accessibilityElementsHidden={tab !== selected} importantForAccessibility={tab === selected ? 'auto' : 'no-hide-descendants'}
          style={{ width, direction: rtl ? 'rtl' : 'ltr' }}>
          {pages[tab]}
        </View>)}
      </Animated.ScrollView>
    </FrostedBackdrop>
    {renderNavigation(position, choose, blurSuspended)}
  </View>;
}

const styles = StyleSheet.create({
  stage: { flex: 1 },
  pager: { flex: 1, direction: 'ltr' },
});
