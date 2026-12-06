import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Easing, type StyleProp, type ViewStyle } from 'react-native';

// The native equivalents of the desktop panel, exit, menu and micro tokens.
const motion = {
  panel: 280,
  exit: 200,
  menu: 160,
  micro: 120,
  enter: Easing.bezier(0.16, 1, 0.3, 1),
  leave: Easing.bezier(0.4, 0, 0.2, 1),
  travel: { menu: 10, filter: 8, replace: 18 },
} as const;

const MotionPreference = createContext(false);

export function useMobileReducedMotion() {
  return useContext(MotionPreference);
}

export function MobileMotionProvider({ children }: { children: ReactNode }) {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let disposed = false;
    let receivedChange = false;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      receivedChange = true;
      setReduced(value);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (!disposed && !receivedChange) setReduced(value);
    }).catch(() => {});
    return () => {
      disposed = true;
      subscription.remove();
    };
  }, []);
  return <MotionPreference.Provider value={reduced}>{children}</MotionPreference.Provider>;
}

const timings = {
  detail: { enter: motion.panel, exit: motion.exit },
  menu: { enter: motion.menu, exit: motion.micro },
} as const;

function move(value: Animated.Value, toValue: number, duration: number, easing = motion.enter) {
  return Animated.timing(value, { toValue, duration, easing, useNativeDriver: true, isInteraction: false });
}

type PresenceOptions = {
  kind: keyof typeof timings;
  from: number;
  ready?: boolean;
  appear?: boolean;
};

export function useMobilePresence(open: boolean, { kind, from, ready = true, appear = false }: PresenceOptions) {
  const reduced = useContext(MotionPreference);
  const initiallyShown = open && (!appear || reduced);
  const [retained, setRetained] = useState(open);
  const [progress] = useState(() => new Animated.Value(initiallyShown ? 1 : 0));
  const [offset] = useState(() => new Animated.Value(initiallyShown ? 0 : from));
  const started = useRef(initiallyShown);
  const timing = timings[kind];

  useLayoutEffect(() => {
    if (!open && !retained) return;
    const destination = open ? 0 : from;
    if (reduced || (!open && !ready)) {
      progress.setValue(open ? 1 : 0);
      offset.setValue(destination);
      started.current = open;
      setRetained(open);
      return;
    }
    if (!retained) {
      progress.setValue(0);
      offset.setValue(from);
      started.current = false;
      setRetained(true);
      return;
    }
    if (!ready) return;
    if (open && !started.current) offset.setValue(from);
    started.current = true;
    const duration = open ? timing.enter : timing.exit;
    const curve = open ? motion.enter : motion.leave;
    const animation = Animated.parallel([
      move(progress, open ? 1 : 0, duration, curve),
      move(offset, destination, duration, curve),
    ]);
    let replaced = false;
    animation.start(({ finished }) => {
      if (!open && finished && !replaced) {
        started.current = false;
        setRetained(false);
      }
    });
    return () => {
      replaced = true;
      animation.stop();
    };
  }, [from, offset, open, progress, ready, reduced, retained, timing]);

  return { mounted: open || (!reduced && retained), progress, offset };
}

export function settlePredictiveDetail(offset: Animated.Value) {
  const animation = move(offset, 0, motion.exit, motion.leave);
  animation.start();
  return animation;
}

export function useDetailLoadingIndicator(pending: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!pending) { setVisible(false); return; }
    const timer = setTimeout(() => setVisible(true), motion.panel);
    return () => clearTimeout(timer);
  }, [pending]);
  return pending && visible;
}

export function MotionPanel({ open, children, style, keepMounted = false }: {
  open: boolean; children: ReactNode; style?: StyleProp<ViewStyle>; keepMounted?: boolean;
}) {
  const { progress, offset, mounted } = useMobilePresence(open, { kind: 'menu', from: motion.travel.menu, appear: true });
  if (!mounted && !keepMounted) return null;
  return <Animated.View pointerEvents={open ? 'auto' : 'none'} accessibilityElementsHidden={!open}
    importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
    style={[style, { opacity: progress, transform: [{ translateY: offset }] }, !mounted && { display: 'none' }]}>
    {children}
  </Animated.View>;
}

// The header and filter controls remain stationary while the filtered rows change.
export function useMotionReveal(identity: string, kind: 'filter' | 'replace', enabled = true) {
  const reduced = useContext(MotionPreference);
  const [progress] = useState(() => new Animated.Value(1));
  const last = useRef(identity);
  const running = useRef<Animated.CompositeAnimation | undefined>(undefined);
  useLayoutEffect(() => {
    const changed = identity !== last.current;
    last.current = identity;
    if (reduced || !enabled) {
      running.current?.stop();
      running.current = undefined;
      progress.setValue(1);
      return;
    }
    if (!changed || running.current) return;
    progress.setValue(0);
    const animation = move(progress, 1, motion.menu);
    running.current = animation;
    animation.start(() => { if (running.current === animation) running.current = undefined; });
  }, [enabled, identity, progress, reduced]);
  useEffect(() => () => running.current?.stop(), []);

  return useMemo(() => {
    const offset = progress.interpolate({ inputRange: [0, 1], outputRange: [motion.travel[kind], 0] });
    return { opacity: progress, transform: kind === 'filter' ? [{ translateY: offset }] : [{ translateX: offset }] };
  }, [kind, progress]);
}
