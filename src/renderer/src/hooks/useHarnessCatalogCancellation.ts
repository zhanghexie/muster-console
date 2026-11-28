import { useEffect, type MutableRefObject } from 'react';

/** Cancel an outstanding native catalog probe when its scope closes or changes. */
export function useHarnessCatalogCancellation(identity: string, request: MutableRefObject<string | null>): void {
  useEffect(() => () => {
    const id = request.current;
    request.current = null;
    if (id) void window.api.agentSession.cancelHarnessModels(id).catch(error => console.warn('模型目录取消失败', error));
  }, [identity, request]);
}
