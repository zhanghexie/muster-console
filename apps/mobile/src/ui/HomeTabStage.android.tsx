import { Host, RNHostView } from '@expo/ui/jetpack-compose';
import { fillMaxSize } from '@expo/ui/jetpack-compose/modifiers';
import { requireNativeView } from 'expo';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { Animated, I18nManager, StyleSheet, View, type NativeSyntheticEvent } from 'react-native';
import { tabOrder, type MobileTab } from './Home';
import type { HomeTabStageProps } from './HomeTabStage';
import { useMobileReducedMotion } from './motion';

type PageScroll = NativeSyntheticEvent<{ currentPage: number; currentPageOffsetFraction: number }>;
type SettledPage = NativeSyntheticEvent<{ position: number }>;
type ScrollInProgress = NativeSyntheticEvent<{ isScrollInProgress: boolean }>;
type DragInteraction = NativeSyntheticEvent<{ kind: 'start' | 'stop' | 'cancel' }>;
type PagerHandle = {
  animateScrollToPage: (page: number) => Promise<void>;
  scrollToPage: (page: number) => Promise<void>;
};

// Attach Animated to the view that emits Expo's direct event before its React wrappers adapt it.
const NativePager = requireNativeView<{
  ref?: Ref<PagerHandle>;
  testID?: string;
  initialPage: number;
  userScrollEnabled: boolean;
  beyondViewportPageCount: number;
  modifiers: ReturnType<typeof fillMaxSize>[];
  onPageScroll: (event: PageScroll) => void;
  onSettledPageChange: (event: SettledPage) => void;
  onScrollInProgressChange: (event: ScrollInProgress) => void;
  onDragInteraction: (event: DragInteraction) => void;
  children: ReactNode;
}>('ExpoUI', 'HorizontalPagerView');
const Pager = Animated.createAnimatedComponent(NativePager);
const fill = [fillMaxSize()];
const lastIndex = tabOrder.length - 1;

export function HomeTabStage({ selected, enabled, select, reselect, pages, renderNavigation }: HomeTabStageProps) {
  const rtl = I18nManager.isRTL;
  const index = tabOrder.indexOf(selected);
  const reduced = useMobileReducedMotion();
  const pager = useRef<PagerHandle>(null);
  const [initialPage] = useState(index);
  const [page] = useState(() => new Animated.Value(index));
  const [fraction] = useState(() => new Animated.Value(0));
  const settledPage = useRef(index);
  const previousSelection = useRef(index);
  const requestedPage = useRef<{ index: number } | null>(null);
  const nativePage = useRef({ aligned: index as number | null, reported: index, scrolling: false });

  const confirmSettled = useCallback(() => {
    const { aligned, reported, scrolling } = nativePage.current;
    // Compose can report the nearest page between the drag and the fling, without repeating it at the snap.
    if (scrolling || aligned === null || aligned !== reported) return;
    const tab = tabOrder[aligned];
    if (!tab) return;
    settledPage.current = aligned;
    if (requestedPage.current && requestedPage.current.index !== aligned) return;
    requestedPage.current = null;
    if (aligned !== previousSelection.current) select(tab);
  }, [select]);

  const handleScroll = useMemo(() => Animated.event([{
    nativeEvent: { currentPage: page, currentPageOffsetFraction: fraction },
  }], {
    useNativeDriver: true,
    listener: ({ nativeEvent: { currentPage, currentPageOffsetFraction } }: PageScroll) => {
      const aligned = currentPageOffsetFraction === 0 ? currentPage : null;
      if (nativePage.current.aligned === aligned) return;
      nativePage.current.aligned = aligned;
      if (aligned !== null) confirmSettled();
    },
  }), [confirmSettled, page, fraction]);
  const position = useMemo(() => Animated.add(page, fraction).interpolate({
    inputRange: [0, lastIndex], outputRange: [0, lastIndex], extrapolate: 'clamp',
  }), [page, fraction]);

  const goTo = useCallback((next: number, animated: boolean) => {
    const view = pager.current;
    if (!view) return;
    const request = { index: next };
    requestedPage.current = request;
    const move = animated ? view.animateScrollToPage(next) : view.scrollToPage(next);
    void move.catch((error: unknown) => {
      if (requestedPage.current !== request) return;
      requestedPage.current = null;
      console.warn('Android home pager could not open the requested page', error);
    });
  }, []);

  useLayoutEffect(() => {
    if (index === previousSelection.current) return;
    previousSelection.current = index;
    // An external destination (for example a pairing link) can change the shared selection.
    const pending = requestedPage.current;
    if (index !== settledPage.current || (pending && pending.index !== index)) goTo(index, enabled && !reduced);
  }, [enabled, goTo, index, reduced]);

  function handleSettled({ nativeEvent: { position: next } }: SettledPage) {
    nativePage.current.reported = next;
    confirmSettled();
  }

  function handleScrollInProgress({ nativeEvent: { isScrollInProgress } }: ScrollInProgress) {
    nativePage.current.scrolling = isScrollInProgress;
    if (!isScrollInProgress) confirmSettled();
  }

  function handleDrag({ nativeEvent: { kind } }: DragInteraction) {
    if (kind === 'start') requestedPage.current = null;
  }

  function choose(tab: MobileTab) {
    if (!enabled) return;
    if (tab === selected && !nativePage.current.scrolling && !requestedPage.current) reselect?.(tab);
    goTo(tabOrder.indexOf(tab), !reduced);
  }

  return <View style={styles.fill} testID="home-tab-stage">
    <Host style={styles.fill} layoutDirection={rtl ? 'rightToLeft' : 'leftToRight'}>
      <Pager ref={pager} testID="home-tab-pager" initialPage={initialPage} userScrollEnabled={enabled}
        beyondViewportPageCount={lastIndex} modifiers={fill} onPageScroll={handleScroll}
        onSettledPageChange={handleSettled} onScrollInProgressChange={handleScrollInProgress} onDragInteraction={handleDrag}>
        {tabOrder.map(tab => <RNHostView key={tab} style={StyleSheet.absoluteFill} modifiers={fill}>
          <View style={[styles.fill, { direction: rtl ? 'rtl' : 'ltr' }]} pointerEvents={tab === selected ? 'auto' : 'none'}
            accessibilityElementsHidden={tab !== selected} importantForAccessibility={tab === selected ? 'auto' : 'no-hide-descendants'}>
            {pages[tab]}
          </View>
        </RNHostView>)}
      </Pager>
    </Host>
    {renderNavigation(position, choose)}
  </View>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
