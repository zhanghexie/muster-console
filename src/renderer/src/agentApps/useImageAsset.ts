import { useAsyncQuery } from '../hooks/useAsyncQuery';
import { useObjectUrl } from '../hooks/useObjectUrl';

/** Read an app image and display it only in its owning workspace and asset slot. */
export function useImageAsset(workspaceId: string, appId: string, assetId: string, thumbnail: boolean): { url: string; error: boolean } {
  const key = JSON.stringify([workspaceId, appId, assetId, thumbnail]);
  const image = useAsyncQuery([key], async () => {
    const file = await window.api.agentApps.readImage(workspaceId, appId, assetId, thumbnail);
    return { key, blob: new Blob([new Uint8Array(file.bytes).buffer], { type: file.mime }) };
  });
  const url = useObjectUrl(image.data?.key === key ? image.data.blob : null);
  return { url: url ?? '', error: !image.loading && Boolean(image.error) };
}
