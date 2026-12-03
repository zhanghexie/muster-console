import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, I18nManager, PanResponder, StyleSheet, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { tabOrder, type MobileTab } from './Home';
import { MotionTab, settleTabSwipe, useMobileReducedMotion } from './motion';

const BACK_EDGE = 24;
const AXIS_DISTANCE = 12;
const HORIZONTAL_RATIO = 1.4;
const LONG_PRESS_DELAY = 500;
const FLICK_DISTANCE = 32;
const FLICK_VELOCITY = 0.65;

interface Swipe {
  from: MobileTab;
  toward: MobileTab;
  travel: number;
  startX: number;
  initialOffset: number;
  settle?: 'commit' | 'cancel';
}

function followFinger(delta: number, travel: number): number {
  return Math.sign(travel) * Math.min(Math.abs(travel), Math.max(0, delta * Math.sign(travel)));
}

export function HomeTabStage({ selected, previous, enabled, select, pages }: {
  selected: MobileTab;
  previous: MobileTab;
  enabled: boolean;
  select: (tab: MobileTab) => void;
  pages: Record<MobileTab, ReactNode>;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const width = measuredWidth || windowWidth;
  const direction = I18nManager.isRTL ? -1 : 1;
  const reduced = useMobileReducedMotion();
  const [offset] = useState(() => new Animated.Value(0));
  const [presentation, setPresentation] = useState<{ swipe: Swipe; landed: boolean }>();
  const touch = useRef<{ x: number; y: number; at: number; swipe?: Swipe } | undefined>(undefined);
  const dragging = useRef<Swipe | undefined>(undefined);
  const returning = useRef<Animated.CompositeAnimation | undefined>(undefined);
  const landedAt = useRef<MobileTab | undefined>(undefined);

  const reset = useCallback(() => {
    const animation = returning.current;
    returning.current = undefined;
    dragging.current = undefined;
    touch.current = undefined;
    animation?.stop();
    offset.setValue(0);
    setPresentation(undefined);
  }, [offset]);

  const finish = useCallback((swipe: Swipe, commit: boolean) => {
    if (dragging.current !== swipe) return;
    if (!commit) { reset(); return; }
    const animation = returning.current;
    returning.current = undefined;
    dragging.current = undefined;
    touch.current = undefined;
    animation?.stop();
    setPresentation({ swipe, landed: true });
    select(swipe.toward);
  }, [reset, select]);

  useLayoutEffect(() => {
    const swipe = dragging.current;
    if (swipe && (!enabled || swipe.from !== selected || Math.abs(swipe.travel) !== width)) reset();
    else if (reduced && swipe?.settle) finish(swipe, swipe.settle === 'commit');
    if (!presentation?.landed) {
      landedAt.current = undefined;
    } else if (selected === presentation.swipe.toward) {
      landedAt.current = selected;
    } else if (landedAt.current !== undefined) {
      landedAt.current = undefined;
      setPresentation(undefined);
    }
  }, [enabled, finish, presentation, reduced, reset, selected, width]);

  useLayoutEffect(() => () => { returning.current?.stop(); }, []);

  const pan = useMemo(() => {
    function settle(commit: boolean) {
      const swipe = dragging.current;
      if (!swipe || swipe.settle) return;
      swipe.settle = commit ? 'commit' : 'cancel';
      if (reduced) { finish(swipe, commit); return; }
      const animation = settleTabSwipe(offset, commit ? swipe.travel : 0, commit);
      returning.current = animation;
      animation.start(({ finished }) => {
        if (finished && returning.current === animation) finish(swipe, commit);
      });
    }

    function position(event: GestureResponderEvent, swipe: Swipe): number {
      return followFinger(event.nativeEvent.pageX - swipe.startX, swipe.travel);
    }

    return PanResponder.create({
      onStartShouldSetPanResponderCapture: ({ nativeEvent }) => {
        const { pageX, pageY, timestamp, touches } = nativeEvent;
        touch.current = enabled && !dragging.current && touches.length === 1 &&
          pageX > BACK_EDGE && pageX < windowWidth - BACK_EDGE ? { x: pageX, y: pageY, at: timestamp } : undefined;
        return false;
      },
      onMoveShouldSetPanResponder: event => {
        const origin = touch.current;
        if (!event || !origin || dragging.current) return false;
        const { nativeEvent } = event;
        const dx = nativeEvent.pageX - origin.x;
        const dy = Math.abs(nativeEvent.pageY - origin.y);
        const horizontal = Math.abs(dx) >= AXIS_DISTANCE && Math.abs(dx) >= dy * HORIZONTAL_RATIO;
        if (nativeEvent.touches.length !== 1 || nativeEvent.timestamp - origin.at >= LONG_PRESS_DELAY ||
            (dy >= AXIS_DISTANCE && !horizontal)) {
          touch.current = undefined;
          return false;
        }
        if (!horizontal) return false;
        const toward = tabOrder[tabOrder.indexOf(selected) - Math.sign(dx) * direction];
        if (!toward) { touch.current = undefined; return false; }
        const travel = Math.sign(dx) * width;
        origin.swipe = { from: selected, toward, travel, startX: origin.x, initialOffset: followFinger(dx, travel) };
        return true;
      },
      onPanResponderGrant: () => {
        const swipe = touch.current?.swipe;
        if (!swipe || !enabled) return;
        dragging.current = swipe;
        offset.setValue(reduced ? 0 : swipe.initialOffset);
        setPresentation({ swipe, landed: false });
      },
      onPanResponderStart: ({ nativeEvent }) => {
        if (nativeEvent.touches.length > 1) settle(false);
      },
      onPanResponderMove: event => {
        const swipe = dragging.current;
        if (!swipe || swipe.settle) return;
        if (event.nativeEvent.touches.length !== 1) { settle(false); return; }
        if (!reduced) offset.setValue(position(event, swipe));
      },
      onPanResponderRelease: (event, { vx }) => {
        const swipe = dragging.current;
        if (!swipe || swipe.settle) return;
        const distance = Math.abs(position(event, swipe));
        const flick = distance >= FLICK_DISTANCE && vx * Math.sign(swipe.travel) >= FLICK_VELOCITY;
        settle(distance >= Math.min(96, width * 0.25) || flick);
      },
      onPanResponderTerminate: () => settle(false),
      onPanResponderReject: () => { touch.current = undefined; },
    });
  }, [direction, enabled, finish, offset, reduced, selected, width, windowWidth]);

  const swipe = presentation?.swipe;
  const interactive = enabled && !reduced && swipe?.from === selected && !presentation?.landed && Math.abs(swipe.travel) === width;
  const neighborOffset = useMemo(() => swipe && Animated.add(offset, -swipe.travel), [offset, swipe]);
  const currentIndex = tabOrder.indexOf(selected);
  const enterFrom = Math.sign(currentIndex - tabOrder.indexOf(previous)) * direction;

  return <View testID="home-tab-stage" style={styles.stage} onLayout={event => setMeasuredWidth(event.nativeEvent.layout.width)} {...pan.panHandlers}>
    {tabOrder.map((tab, index) => <MotionTab key={tab} active={tab === selected} from={enterFrom}
      leaveTo={Math.sign(index - currentIndex) * direction} snapped={presentation?.landed && swipe?.toward === selected}
      swipeOffset={interactive ? (tab === swipe.from ? offset : tab === swipe.toward ? neighborOffset : undefined) : undefined}>
      {pages[tab]}
    </MotionTab>)}
  </View>;
}

const styles = StyleSheet.create({ stage: { flex: 1, overflow: 'hidden' } });
