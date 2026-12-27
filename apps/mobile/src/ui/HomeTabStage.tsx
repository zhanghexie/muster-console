import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, AppState, I18nManager, ScrollView, StyleSheet, View, useWindowDimensions, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { tabOrder, type MobileTab } from './Home';
import { useMobileReducedMotion } from './motion';

const reversedTabOrder = [...tabOrder].reverse();
const lastIndex = tabOrder.length - 1;
type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
type Navigation = (position: Animated.AnimatedInterpolation<number>, select: (tab: MobileTab) => void) => ReactNode;

export type HomeTabStageProps = {
  selected: MobileTab;
  enabled: boolean;
  select: (tab: MobileTab) => void;
  reselect?: (tab: MobileTab) => void;
  pages: Record<MobileTab, ReactNode>;
  renderNavigation: Navigation;
};

export function HomeTabStage({ selected, enabled, select, reselect, pages, renderNavigation }: HomeTabStageProps) {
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
  const anchor = useRef({ width, index, enabled, reduced });

  // Scroll events feed the indicator entirely on the native animation graph.
  const handleScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { x: offset } } }],
    { useNativeDriver: true }), [offset]);
  const position = useMemo(() => offset.interpolate({ inputRange: [0, width * lastIndex],
    outputRange: rtl ? [lastIndex, 0] : [0, lastIndex], extrapolate: 'clamp' }), [offset, rtl, width]);

  const goTo = useCallback((nextIndex: number, animated: boolean) => {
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
    return () => change.remove();
  }, [enabled, goTo, index]);

  useLayoutEffect(() => {
    const previous = anchor.current;
    anchor.current = { width, index, enabled, reduced };
    if (previous.width === width && previous.index === index && previous.enabled === enabled && previous.reduced === reduced) return;
    dragging.current = false;
    goTo(index, previous.width === width && previous.index !== index && previous.enabled && enabled && !reduced);
  }, [enabled, goTo, index, reduced, width]);

  function choose(tab: MobileTab) {
    if (tab === selected && !dragging.current) reselect?.(tab);
    if (tab === selected && dragging.current) goTo(index, !reduced);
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
    const velocity = (nativeEvent.velocity?.x ?? 0) * direction;
    const projected = ((nativeEvent.targetContentOffset?.x ?? index * width) - index * width) * direction;
    const flick = distance >= Math.min(48, width * 0.14) && (velocity > 0.8 || (velocity > 0 && projected >= width / 2));
    const next = flick || (distance >= Math.min(96, width * 0.25) && velocity > -0.5)
      ? Math.max(0, Math.min(lastIndex, index + direction)) : index;
    if (next === index) goTo(index, !reduced);
    else select(order[next]);
  }

  return <View style={styles.stage} onLayout={event => setMeasuredWidth(event.nativeEvent.layout.width)} testID="home-tab-stage">
    <Animated.ScrollView ref={pager} testID="home-tab-pager" horizontal pagingEnabled directionalLockEnabled nestedScrollEnabled
      scrollEnabled={enabled} bounces={false} overScrollMode="never" showsHorizontalScrollIndicator={false}
      automaticallyAdjustContentInsets={false} contentInsetAdjustmentBehavior="never" scrollsToTop={false}
      scrollEventThrottle={16} onScroll={handleScroll} contentOffset={contentOffset}
      onScrollBeginDrag={() => { dragging.current = enabled; }}
      onScrollEndDrag={endDrag} onTouchCancel={cancelDrag} style={styles.pager}>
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
