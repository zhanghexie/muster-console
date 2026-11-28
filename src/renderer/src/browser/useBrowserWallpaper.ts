import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { readHomeWallpaper } from '../browserHomeAppearance';
import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useObjectUrl } from '../hooks/useObjectUrl';

/** Own the home wallpaper read, object URL and delayed visible error report. */
export function useBrowserWallpaper(id: string | undefined, visible: boolean, onError: (message: string) => void): {
  imageUrl: string | null; loadError: string;
} {
  const { t } = useTranslation();
  const wallpaper = useAsyncQuery(id ? [id] : null, async () => ({ id, file: await readHomeWallpaper(id!) }));
  const file = id && wallpaper.data?.id === id ? wallpaper.data.file : null;
  const imageUrl = useObjectUrl(file);
  const loadError = id && !wallpaper.loading && wallpaper.error
    ? t('读取壁纸失败：{{error}}', { error: String(wallpaper.error) }) : '';
  const reported = useRef('');
  useEffect(() => {
    if (!loadError) reported.current = '';
    else if (visible && reported.current !== loadError) {
      reported.current = loadError;
      onError(loadError);
    }
  }, [loadError, visible, onError]);
  return { imageUrl, loadError };
}
