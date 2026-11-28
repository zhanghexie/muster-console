import { useComposerDraftBinding } from '../../hooks/useComposerDraftBinding';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { ComposerEditableHandle } from '../ComposerEditable';

interface Params {
  draftBucket: string | null;
  initialText?: string;
  skillContext?: { scope: string; extensionSkillNames?: readonly string[] };
  editableRef: MutableRefObject<ComposerEditableHandle | null>;
  onValueChange?: (text: string) => void;
}

/** 草稿持久化：挂载/切区时读入；外部（拖拽）改动经事件同步；
 *  echoValue（=applyValue）是所有「外部写入输入框」的统一回灌口。 */
export function useComposerDraft({
  draftBucket, initialText, skillContext,
  editableRef,
  onValueChange
}: Params): {
  value: string;
  setValue: Dispatch<SetStateAction<string>>;
  valueRef: MutableRefObject<string>;
  hasText: boolean;
  setHasText: Dispatch<SetStateAction<boolean>>;
  onValueChangeRef: MutableRefObject<Params['onValueChange']>;
  echoValue: (next: string) => void;
  applyValue: (next: string) => void;
} {
  return useComposerDraftBinding(draftBucket, initialText, editableRef, onValueChange, skillContext);
}
