import { useCallback, useEffect, useRef } from 'react';
import type { FileEditorHandle } from '../components/FileEditor';
import type { RightWorkspaceBridge } from '../rightWorkspace';

/** Own file editor handles and flush the active draft when the panel hides or unmounts. */
export function useFilesPanelEditors(bridge: RightWorkspaceBridge | null, active: boolean, flashTip: (message: string) => void) {
  const bridgeRef = useRef(bridge); bridgeRef.current = bridge;
  const tabEditors = useRef(new Map<string, FileEditorHandle>());
  const editorRef = useRef<FileEditorHandle>(null);
  const flush = useCallback(async () => {
    const current = bridgeRef.current?.current;
    if (current) await tabEditors.current.get(current.id)?.flush();
    await editorRef.current?.flush();
  }, []);
  useEffect(() => {
    if (!active) void flush().catch(error => flashTip(String(error instanceof Error ? error.message : error)));
  }, [active, flush, flashTip]);
  useEffect(() => () => {
    void flush().catch(error => flashTip(String(error instanceof Error ? error.message : error)));
  }, [flush, flashTip]);
  return { bridgeRef, tabEditors, editorRef, flush };
}
