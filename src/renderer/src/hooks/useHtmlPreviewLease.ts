import { useEffect, useState } from 'react';
import type { WorkspaceFileRef } from '../../../shared/types';
import { isWebGateway } from '../webGatewayEnvironment';

/** Own one Web HTML preview lease and release late or superseded tokens. */
export function useHtmlPreviewLease(fileRef: WorkspaceFileRef | undefined, rootsRevision: number) {
  const scope = JSON.stringify([fileRef, rootsRevision]);
  const [webBase, setWebBase] = useState<{ scope: string; url?: string; error?: string }>();
  useEffect(() => {
    if (!isWebGateway() || !fileRef) return;
    let alive = true;
    let token: string | undefined;
    const release = (value: string): void => { void window.api.fs.releasePreview(value).catch(err => console.warn('[html-preview] release failed', err)); };
    void window.api.fs.createPreview(fileRef).then(result => {
      token = result.token;
      if (!alive) { if (token) release(token); return; }
      setWebBase({ scope, ...(result.ok && result.path ? { url: new URL(result.path, location.href).href } : { error: result.error ?? 'preview unavailable' }) });
    }).catch(err => { if (alive) setWebBase({ scope, error: err instanceof Error ? err.message : String(err) }); });
    return () => { alive = false; if (token) release(token); };
  }, [scope]);
  return { scope, webBase };
}
