import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Image, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';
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

export function ThreadImageViewer({ image, colors, close }: { image: ImagePreview; colors: MobileColors; close: () => void }) {
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [intrinsic, setIntrinsic] = useState({ width: 0, height: 0 });
  const [translation] = useState(() => new Animated.ValueXY());
  const position = useRef({ x: 0, y: 0 });
  const start = useRef(position.current);
  const fit = intrinsic.width > 0 && intrinsic.height > 0
    ? Math.min(viewport.width / intrinsic.width, viewport.height / intrinsic.height) : 0;
  const width = fit ? intrinsic.width * fit : viewport.width;
  const height = fit ? intrinsic.height * fit : viewport.height;
  const boundX = Math.max(0, (width * zoom - viewport.width) / 2);
  const boundY = Math.max(0, (height * zoom - viewport.height) / 2);
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => (boundX > 0 || boundY > 0) && Math.hypot(gesture.dx, gesture.dy) > 3,
    onPanResponderGrant: () => { start.current = position.current; },
    onPanResponderMove: (_, { dx, dy }) => {
      const next = {
        x: Math.max(-boundX, Math.min(boundX, start.current.x + dx)),
        y: Math.max(-boundY, Math.min(boundY, start.current.y + dy)),
      };
      position.current = next;
      translation.setValue(next);
    },
  }), [boundX, boundY, translation]);

  function changeZoom(delta: number) {
    setZoom(value => Math.min(4, Math.max(1, value + delta)));
    position.current = { x: 0, y: 0 };
    translation.setValue(position.current);
  }

  return <View testID="thread-image-preview" style={[layout.fill, { backgroundColor: colors.page }]}>
    <View style={styles.viewerHeader}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.viewerTitle, { color: colors.text }]}>{image.title}</Text>
      <IconButton colors={colors} label={t('关闭图片预览')} icon="close" onPress={close} />
    </View>
    <View {...drag.panHandlers} style={styles.viewport} onLayout={({ nativeEvent }) => setViewport(nativeEvent.layout)}>
      {failed ? <Text accessibilityRole="alert" style={[styles.previewError, { color: colors.secondary }]}>{t('图片暂时无法显示')}</Text>
        : <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { transform: [
          { translateX: translation.x }, { translateY: translation.y }, { scale: zoom },
        ] }]}>
          <Image source={{ uri: image.uri }} accessibilityLabel={image.title} resizeMode="contain" style={layout.fill}
            onLoad={({ nativeEvent }) => setIntrinsic(nativeEvent.source)} onError={() => setFailed(true)} />
        </Animated.View>}
    </View>
    {!failed ? <View style={[styles.zoom, { borderColor: colors.line }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={t('缩小')} accessibilityState={{ disabled: zoom <= 1 }} disabled={zoom <= 1}
        style={styles.zoomButton} onPress={() => changeZoom(-1)}><Glyph name="remove" size={23} color={zoom <= 1 ? colors.disabled : colors.text} /></Pressable>
      <Text accessibilityLiveRegion="polite" style={[styles.zoomValue, { color: colors.text }]}>{zoom * 100}%</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t('放大')} accessibilityState={{ disabled: zoom >= 4 }} disabled={zoom >= 4}
        style={styles.zoomButton} onPress={() => changeZoom(1)}><Glyph name="add" size={23} color={zoom >= 4 ? colors.disabled : colors.text} /></Pressable>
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
