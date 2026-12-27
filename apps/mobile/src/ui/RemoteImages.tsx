import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import { MOBILE_WORKSPACE_AVATAR_PREFIX, type MobileImageRef } from '@muster/mobile-protocol';
import { t } from '../i18n';
import type { MobileModel, MobileThreadRef } from '../model';
import { mobileWorkspaceIconSource } from '../workspaceIcons';
import { Glyph, IconButton, Identity } from './Primitives';
import { layout, type MobileColors } from './theme';

export type ImagePreview = { uri: string; title: string };

function useResolvedImage(key: string | undefined, load: (() => Promise<string>) | undefined, online: boolean) {
  const [state, setState] = useState<{ key: string; uri?: string; error?: boolean }>();
  const [retry, setRetry] = useState(0);
  const current = state?.key === key ? state : undefined;
  const uri = current?.uri;
  useEffect(() => {
    if (!key || !load || uri) return;
    let active = true;
    setState({ key });
    void load().then(
      path => { if (active) setState({ key, uri: path }); },
      () => { if (active) setState({ key, error: true }); },
    );
    return () => { active = false; };
  }, [key, load, online, retry, uri]);
  return { uri, failed: current?.error, retry: () => {
    if (!key) return;
    setState({ key });
    setRetry(value => value + 1);
  } };
}

export function WorkspaceIdentity({ title, glyph, kind, colors, hostId, workspaceId, mediaVersion, online, loadAvatar }: {
  title: string; glyph?: string; kind?: 'agent' | 'worker'; colors: MobileColors;
  hostId?: string; workspaceId?: string; mediaVersion?: number; online?: boolean; loadAvatar?: MobileModel['loadWorkspaceAvatar'];
}) {
  const imageId = glyph?.startsWith(MOBILE_WORKSPACE_AVATAR_PREFIX) ? glyph.slice(MOBILE_WORKSPACE_AVATAR_PREFIX.length) : undefined;
  const load = useCallback(async () => {
    if (!loadAvatar || !hostId || !workspaceId || !imageId) throw new Error(t('没有可用的头像'));
    return loadAvatar(hostId, workspaceId, imageId);
  }, [hostId, imageId, loadAvatar, workspaceId]);
  const key = imageId ? JSON.stringify([hostId, mediaVersion, workspaceId, imageId]) : undefined;
  const { uri } = useResolvedImage(key, loadAvatar ? load : undefined, !!online);
  const source = mobileWorkspaceIconSource(glyph) ?? (uri ? { uri } : undefined);
  return <Identity title={title} glyph={glyph} kind={kind} colors={colors} source={source} />;
}

export function MessageImage({ image, reference, messageId, mediaVersion, loadImage, online, colors, onOpen }: {
  image: MobileImageRef; reference: MobileThreadRef; messageId: string; loadImage?: MobileModel['loadImage'];
  mediaVersion?: number; online: boolean; colors: MobileColors; onOpen: (preview: ImagePreview) => void;
}) {
  const { id, name } = image;
  const { hostId, kind, id: targetId } = reference;
  const key = JSON.stringify([hostId, mediaVersion, kind, targetId, messageId, id]);
  const load = useCallback(async () => {
    if (!loadImage) throw new Error(t('电脑版本不支持图片预览'));
    return loadImage({ hostId, kind, id: targetId }, messageId, id);
  }, [hostId, id, kind, loadImage, messageId, targetId]);
  const { uri, failed, retry } = useResolvedImage(key, loadImage ? load : undefined, online);
  return <ImageCard key={key} title={name || t('会话图片')} uri={uri} loading={!!loadImage && !uri && !failed} onOpen={onOpen}
    action={failed ? (online ? t('点按重试') : t('电脑离线，图片暂时不可用')) : undefined}
    onLoad={loadImage && (uri || (failed && online)) ? retry : undefined}
    colors={colors} testID={`message-image-${id}`} />;
}

export function LinkedImage({ source, alt, colors, onOpen }: {
  source: string; alt: string; colors: MobileColors; onOpen: (preview: ImagePreview) => void;
}) {
  const supported = /^https:\/\/[^\s\p{Cc}]+$/iu.test(source);
  const [shown, setShown] = useState(false);
  return <ImageCard key={source} title={alt || t('网络图片')} uri={shown && supported ? source : undefined} colors={colors} onOpen={onOpen}
    action={!shown && supported ? t('点按加载网络图片') : !supported ? t('图片源不可用') : undefined}
    onLoad={supported ? () => setShown(true) : undefined} testID="linked-image" />;
}

function ImageCard({ title, uri, loading, action, onLoad, onOpen, colors, testID }: {
  title: string; uri?: string; loading?: boolean; action?: string; onLoad?: () => void;
  onOpen: (preview: ImagePreview) => void; colors: MobileColors; testID: string;
}) {
  const [openWhenReady, setOpenWhenReady] = useState(false);
  const [badUri, setBadUri] = useState<string>();
  const ready = uri && uri !== badUri ? uri : undefined;
  useEffect(() => {
    if (!openWhenReady) return;
    if (ready) {
      setOpenWhenReady(false);
      onOpen({ uri: ready, title });
    } else if (!loading && action) setOpenWhenReady(false);
  }, [action, loading, onOpen, openWhenReady, ready, title]);
  const canOpen = !!(ready || loading || onLoad);
  function press() {
    if (ready) onOpen({ uri: ready, title });
    else {
      setOpenWhenReady(true);
      onLoad?.();
    }
  }
  return (
    <Pressable testID={testID} disabled={!canOpen} onPress={canOpen ? press : undefined} accessibilityRole={canOpen ? 'button' : 'image'}
      accessibilityLabel={title} accessibilityHint={ready ? t('打开图片预览') : action}
      style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      {ready ? <Image source={{ uri: ready }} accessibilityLabel={title} resizeMode="contain"
        onError={() => setBadUri(ready)} style={styles.image} /> : (
        <View style={styles.placeholder}>
          {loading ? <ActivityIndicator size="small" color={colors.accent} /> : <Glyph name="image-outline" color={colors.muted} />}
          <View style={styles.labels}>
            <Text numberOfLines={2} style={[styles.title, { color: colors.text }]}>{title}</Text>
            {action || badUri ? <Text style={[styles.hint, { color: colors.muted }]}>{action || t('图片暂时无法显示')}</Text> : null}
          </View>
        </View>
      )}
    </Pressable>
  );
}

type Point = { x: number; y: number };
type TouchFrame = Point & { distance: number; count: number };

function touchFrame({ nativeEvent }: GestureResponderEvent, viewport: { width: number; height: number }): TouchFrame | undefined {
  const [a, b] = nativeEvent.touches;
  if (!a) return;
  return {
    x: (a.locationX + (b ?? a).locationX - viewport.width) / 2,
    y: (a.locationY + (b ?? a).locationY - viewport.height) / 2,
    distance: b ? Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY) : 0,
    count: nativeEvent.touches.length,
  };
}

export function ThreadImageViewer({ image, colors, close }: { image: ImagePreview; colors: MobileColors; close: () => void }) {
  const [view, setView] = useState({ x: 0, y: 0, zoom: 1 });
  const { zoom } = view;
  const currentView = useRef(view);
  const [failed, setFailed] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [intrinsic, setIntrinsic] = useState({ width: 0, height: 0 });
  const frame = useRef<TouchFrame | undefined>(undefined);
  const tap = useRef<(Point & { time: number }) | undefined>(undefined);
  const previousTap = useRef(tap.current);
  const fit = intrinsic.width > 0 && intrinsic.height > 0
    ? Math.min(viewport.width / intrinsic.width, viewport.height / intrinsic.height) : 0;
  const width = fit ? intrinsic.width * fit : viewport.width;
  const height = fit ? intrinsic.height * fit : viewport.height;
  function transform(requested: number, from: Point = { x: 0, y: 0 }, to = from) {
    const next = Math.min(4, Math.max(1, requested));
    const previous = currentView.current;
    const ratio = next / previous.zoom;
    const limit = (value: number, size: number, area: number) => {
      const bound = Math.max(0, (size * next - area) / 2);
      return Math.max(-bound, Math.min(bound, value));
    };
    // Keep the image point beneath the old midpoint under the new one, until an edge is reached.
    // Publish translation and scale together. Mixing Animated.ValueXY updates
    // with a render-driven scale can apply an older scale during a pinch on iOS.
    const x = limit(to.x + (previous.x - from.x) * ratio, width, viewport.width);
    const y = limit(to.y + (previous.y - from.y) * ratio, height, viewport.height);
    if (previous.zoom === next && previous.x === x && previous.y === y) return;
    currentView.current = { x, y, zoom: next };
    setView(currentView.current);
  }

  useLayoutEffect(() => { transform(currentView.current.zoom); }, [width, height, viewport.width, viewport.height]);

  function start(event: GestureResponderEvent) {
    const point = touchFrame(event, viewport);
    frame.current = point;
    tap.current = point?.count === 1 ? { ...point, time: event.nativeEvent.timestamp } : undefined;
    if (!tap.current) previousTap.current = undefined;
  }

  function move(event: GestureResponderEvent) {
    const last = frame.current;
    const point = touchFrame(event, viewport);
    frame.current = point;
    if (!point || !last || last.count !== point.count) return;
    if (tap.current && Math.hypot(point.x - tap.current.x, point.y - tap.current.y) > 8) tap.current = undefined;
    transform(last.distance > 0 ? currentView.current.zoom * point.distance / last.distance : currentView.current.zoom, last, point);
  }

  function release(event: GestureResponderEvent) {
    const current = tap.current;
    const previous = previousTap.current;
    frame.current = tap.current = previousTap.current = undefined;
    if (!current || event.nativeEvent.timestamp - current.time > 300) return;
    if (previous && current.time - previous.time <= 330 && Math.hypot(current.x - previous.x, current.y - previous.y) < 28) {
      transform(currentView.current.zoom > 1 ? 1 : 2, current);
    } else previousTap.current = current;
  }

  return <View testID="thread-image-preview" style={[layout.fill, { backgroundColor: colors.page }]}>
    <View style={styles.viewerHeader}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.viewerTitle, { color: colors.text }]}>{image.title}</Text>
      <IconButton colors={colors} label={t('关闭图片预览')} icon="close" onPress={close} />
    </View>
    <View testID="image-viewport" onStartShouldSetResponder={() => !failed} onResponderStart={start} onResponderMove={move}
      onResponderEnd={event => { frame.current = touchFrame(event, viewport); }}
      onResponderRelease={release} onResponderTerminate={() => { frame.current = tap.current = previousTap.current = undefined; }}
      style={styles.viewport} onLayout={({ nativeEvent }) => setViewport(nativeEvent.layout)}>
      {failed ? <Text accessibilityRole="alert" style={[styles.previewError, { color: colors.secondary }]}>{t('图片暂时无法显示')}</Text>
        : <View testID="image-transform" pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [
          { translateX: view.x }, { translateY: view.y }, { scale: zoom },
        ] }]}>
          <Image source={{ uri: image.uri }} accessibilityLabel={image.title} resizeMode="contain" style={layout.fill}
            onLoad={({ nativeEvent }) => setIntrinsic(nativeEvent.source)} onError={() => setFailed(true)} />
        </View>}
    </View>
    {!failed ? <View style={[styles.zoom, { borderColor: colors.line }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('缩小')} accessibilityState={{ disabled: zoom <= 1 }} disabled={zoom <= 1}
        style={styles.zoomButton} onPress={() => transform(currentView.current.zoom - 1)}><Glyph name="remove" size={23} color={zoom <= 1 ? colors.disabled : colors.text} /></Pressable>
      <Text accessibilityLiveRegion="polite" style={[styles.zoomValue, { color: colors.text }]}>{Math.round(zoom * 100)}%</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t('放大')} accessibilityState={{ disabled: zoom >= 4 }} disabled={zoom >= 4}
        style={styles.zoomButton} onPress={() => transform(currentView.current.zoom + 1)}><Glyph name="add" size={23} color={zoom >= 4 ? colors.disabled : colors.text} /></Pressable>
    </View> : null}
  </View>;
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, minWidth: 80 },
  image: { width: '100%', height: 180 },
  viewerHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8 },
  viewerTitle: { flex: 1, fontSize: 16, fontWeight: '700' },
  viewport: { flex: 1, overflow: 'hidden', justifyContent: 'center', alignItems: 'center' },
  previewError: { fontSize: 15, lineHeight: 22, textAlign: 'center', padding: 16 },
  zoom: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  zoomButton: { minHeight: 48, minWidth: 48, alignItems: 'center', justifyContent: 'center' },
  zoomValue: { minWidth: 48, textAlign: 'center', fontSize: 14, fontVariant: ['tabular-nums'] },
  placeholder: { flexDirection: 'row', alignItems: 'center', gap: 9, padding: 10 },
  labels: { flexShrink: 1 },
  title: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  hint: { fontSize: 12, lineHeight: 17 },
});
