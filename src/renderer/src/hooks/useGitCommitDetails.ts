import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitScopedOperations } from '../../../shared/gitOperations';
import type { GitFileChange } from '../../../shared/types';

/** Own the selected commit's files and diff, retaining successful reads while hidden. */
export function useGitCommitDetails({ git, active, historyReady, workspaceId, rootsRevision, repoPath, selected, unavailable }: {
  git: GitScopedOperations; active: boolean; historyReady: boolean; workspaceId: string; rootsRevision: number;
  repoPath: string; selected: string | null; unavailable: string;
}) {
  const [files, setFiles] = useState<GitFileChange[]>([]);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [filesLoading, setFilesLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState('');
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const filesKey = JSON.stringify([workspaceId, rootsRevision, repoPath, selected]);
  const diffKey = JSON.stringify([filesKey, selectedFile]);
  const current = useRef({ active, filesKey, diffKey });
  current.current = { active, filesKey, diffKey };
  const loadedFiles = useRef<string>();
  const loadedDiff = useRef<string>();
  const clearDetail = useCallback(() => {
    loadedFiles.current = undefined; loadedDiff.current = undefined;
    setFiles([]); setFilesError(null); setFilesLoading(false); setSelectedFile(null);
    setDiffText(''); setDiffError(null); setDiffLoading(false);
  }, []);

  useEffect(() => {
    if (!active) { setFilesLoading(false); return; }
    if (!selected || !historyReady || loadedFiles.current === filesKey) return;
    if (typeof git?.commitFiles !== 'function') { setFilesError(unavailable); setFilesLoading(false); return; }
    let live = true;
    const valid = () => live && current.current.active && current.current.filesKey === filesKey;
    clearDetail();
    setFilesLoading(true);
    void git.commitFiles(repoPath, selected).then(result => {
      if (!valid()) return;
      const mapped: GitFileChange[] = (result.files ?? []).map(file => ({
        path: file.path, index: (file.status && file.status[0]) || 'M', working_dir: ' '
      }));
      loadedFiles.current = filesKey;
      setFiles(mapped);
      setSelectedFile(mapped[0]?.path ?? null);
    }).catch(error => {
      if (valid()) { setFiles([]); setFilesError(String(error)); }
    }).finally(() => { if (valid()) setFilesLoading(false); });
    return () => { live = false; };
  }, [git, active, selected, repoPath, historyReady, filesKey, clearDetail, unavailable]);

  useEffect(() => {
    if (!active) { setDiffLoading(false); return; }
    if (!selected || !selectedFile || loadedFiles.current !== filesKey || loadedDiff.current === diffKey) return;
    if (typeof git?.commitDiff !== 'function') { setDiffError(unavailable); return; }
    let live = true;
    const valid = () => live && current.current.active && current.current.diffKey === diffKey;
    loadedDiff.current = undefined;
    setDiffText(''); setDiffError(null); setDiffLoading(true);
    void git.commitDiff(repoPath, selected, selectedFile).then(result => {
      if (!valid()) return;
      loadedDiff.current = diffKey;
      setDiffText(result.diff ?? ''); setDiffLoading(false);
    }).catch(error => {
      if (valid()) { setDiffText(''); setDiffError(String(error)); setDiffLoading(false); }
    });
    return () => { live = false; };
  }, [git, active, selected, selectedFile, repoPath, filesKey, diffKey, unavailable]);
  return { files, filesError, filesLoading, selectedFile, setSelectedFile, diffText, diffError, diffLoading, clearDetail };
}
