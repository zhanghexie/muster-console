import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { DRAFT_CHANGE_EVENT, getDraft, setDraft } from '../composerDrafts';
import { leadingComposerSkill } from '../../../shared/composerSkills';
import type { ComposerEditableHandle } from '../components/ComposerEditable';
import { useDomEvent } from './useDomEvent';

/** Bind a draft bucket to the committed contenteditable and its external change events. */
export function useComposerDraftBinding(bucket: string | null, initialText: string | undefined,
  editor: MutableRefObject<ComposerEditableHandle | null>, onChange?: (text: string) => void,
  skillContext?: { scope: string; extensionSkillNames?: readonly string[] }): {
    value: string; setValue: Dispatch<SetStateAction<string>>; valueRef: MutableRefObject<string>;
    hasText: boolean; setHasText: Dispatch<SetStateAction<boolean>>;
    onValueChangeRef: MutableRefObject<((text: string) => void) | undefined>; echoValue(next: string): void; applyValue(next: string): void;
  } {
  const [value, setValue] = useState('');
  const valueRef = useRef('');
  const [hasText, setHasText] = useState(false);
  const onValueChangeRef = useRef(onChange); onValueChangeRef.current = onChange;
  const seed = useRef(initialText);
  const write = useCallback((next: string) => {
    valueRef.current = next; setValue(next); setHasText(next.trim().length > 0);
    if (bucket) setDraft(bucket, next);
    onValueChangeRef.current?.(next);
    editor.current?.setText(next);
  }, [bucket, editor]);
  useLayoutEffect(() => { write(bucket ? getDraft(bucket) : seed.current ?? ''); }, [bucket, write]);
  const skillContextRef = useRef(skillContext); skillContextRef.current = skillContext;
  const skillScope = skillContext?.scope;
  const previousSkillScope = useRef(skillScope);
  useLayoutEffect(() => {
    const context = skillContextRef.current;
    if (context && previousSkillScope.current !== skillScope) {
      const skill = leadingComposerSkill(valueRef.current, context.extensionSkillNames);
      if (skill && (skill.path || skill.token.startsWith('/skill:'))) {
        write(valueRef.current.slice(skill.token.length).replace(/^ /, ''));
      }
    }
    previousSkillScope.current = skillScope;
  }, [skillScope, write]);
  useDomEvent(window, DRAFT_CHANGE_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<{ workspaceId: string; text: string }>).detail;
    if (detail?.workspaceId === bucket) write(detail.text);
  });
  return { value, setValue, valueRef, hasText, setHasText, onValueChangeRef, echoValue: write, applyValue: write };
}
