import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { MOBILE_WORKSPACE_AVATAR_PREFIX, type MobileImageRef } from '@muster/mobile-protocol';
import type { MobileModel, MobileThreadRef } from '../model';
import { mobileWorkspaceIconSource } from '../workspaceIcons';
import { Glyph, Identity } from './Primitives';
import type { MobileColors } from './theme';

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
    if (!loadAvatar || !hostId || !workspaceId || !imageId) throw new Error('没有可用的头像');
    return loadAvatar(hostId, workspaceId, imageId);
  }, [hostId, imageId, loadAvatar, workspaceId]);
  const key = imageId ? JSON.stringify([hostId, mediaVersion, workspaceId, imageId]) : undefined;
  const { uri } = useResolvedImage(key, loadAvatar ? load : undefined, !!online);
  const source = mobileWorkspaceIconSource(glyph) ?? (uri ? { uri } : undefined);
  return <Identity title={title} glyph={glyph} kind={kind} colors={colors} source={source} />;
}

export function MessageImage({ image, reference, messageId, mediaVersion, loadImage, online, colors }: {
  image: MobileImageRef; reference: MobileThreadRef; messageId: string; loadImage?: MobileModel['loadImage'];
  mediaVersion?: number; online: boolean; colors: MobileColors;
}) {
  const { id, name } = image;
  const { hostId, kind, id: targetId } = reference;
  const key = JSON.stringify([hostId, mediaVersion, kind, targetId, messageId, id]);
  const load = useCallback(async () => {
    if (!loadImage) throw new Error('电脑版本不支持图片预览');
    return loadImage({ hostId, kind, id: targetId }, messageId, id);
  }, [hostId, id, kind, loadImage, messageId, targetId]);
  const { uri, failed, retry } = useResolvedImage(key, loadImage ? load : undefined, online);
  return <ImageCard title={name || '会话图片'} uri={uri} loading={!!loadImage && !uri && !failed}
    action={failed ? (online ? '点按重试' : '电脑离线，图片暂时不可用') : undefined}
    onLoad={loadImage && (uri || (failed && online)) ? retry : undefined}
    colors={colors} testID={`message-image-${id}`} />;
}

export function LinkedImage({ source, alt, colors }: { source: string; alt: string; colors: MobileColors }) {
  const supported = /^https:\/\/[^\s\p{Cc}]+$/iu.test(source);
  const [shown, setShown] = useState(false);
  return <ImageCard title={alt || '网络图片'} uri={shown && supported ? source : undefined} colors={colors}
    action={!shown && supported ? '点按加载网络图片' : !supported ? '图片源不可用' : undefined}
    onLoad={supported ? () => setShown(true) : undefined} testID="linked-image" />;
}

function ImageCard({ title, uri, loading, action, onLoad, colors, testID }: {
  title: string; uri?: string; loading?: boolean; action?: string; onLoad?: () => void; colors: MobileColors; testID: string;
}) {
  const [larger, setLarger] = useState(false);
  const [badUri, setBadUri] = useState<string>();
  const ready = !!uri && uri !== badUri;
  const press = ready ? () => setLarger(value => !value) : onLoad;
  return (
    <Pressable testID={testID} disabled={!press} onPress={press} accessibilityRole={press ? 'button' : 'image'}
      accessibilityLabel={title} accessibilityHint={ready ? (larger ? '恢复预览大小' : '放大图片') : action}
      style={[styles.card, { backgroundColor: colors.raised, borderColor: colors.line }]}>
      {ready ? <Image source={{ uri }} accessibilityLabel={title} resizeMode="contain"
        onError={() => setBadUri(uri)} style={[styles.image, larger && styles.large]} /> : (
        <View style={styles.placeholder}>
          {loading ? <ActivityIndicator size="small" color={colors.accent} /> : <Glyph name="image-outline" color={colors.muted} />}
          <View style={styles.labels}>
            <Text numberOfLines={2} style={[styles.title, { color: colors.text }]}>{title}</Text>
            {action || badUri ? <Text style={[styles.hint, { color: colors.muted }]}>{action || '图片暂时无法显示'}</Text> : null}
          </View>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, minWidth: 80 },
  image: { width: '100%', height: 180 },
  large: { height: 350 },
  placeholder: { flexDirection: 'row', alignItems: 'center', gap: 9, padding: 10 },
  labels: { flexShrink: 1 },
  title: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  hint: { fontSize: 12, lineHeight: 17 },
});
