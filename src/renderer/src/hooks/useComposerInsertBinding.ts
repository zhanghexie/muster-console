import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { ChatImageAttachment } from '../../../shared/types';
import { useUiStore } from '../store';
import type { ComposerEditableHandle } from '../components/ComposerEditable';

const claimedInserts = new WeakSet<object>();

/** Claim targeted composer inserts and deliver them to the committed editor once. */
export function useComposerInsertBinding(draftBucket: string | null, requireTarget: boolean,
  valueRef: MutableRefObject<string>, applyValue: (value: string) => void,
  editableRef: MutableRefObject<ComposerEditableHandle | null>,
  setImages?: Dispatch<SetStateAction<ChatImageAttachment[]>>, onTargetedInsert?: () => void): void {
  const { composerInsert, clearComposerInsert } = useUiStore();
  useEffect(() => {
    if (!composerInsert || claimedInserts.has(composerInsert)) return;
    // 定向投递（target=会话草稿桶）：只由目标 composer 消费，其余挂载实例跳过不清槽
    if ((requireTarget && !composerInsert.target) || (composerInsert.target && composerInsert.target !== draftBucket)) return;
    claimedInserts.add(composerInsert);
    if (composerInsert.target) onTargetedInsert?.();
    const chunk = composerInsert.text;
    const prev = valueRef.current;
    // replace（R-20 建议回复点击）：整框替换草稿；缺省仍是追加（划词插入原行为）
    if (chunk || composerInsert.replace) {
      const next =
        composerInsert.replace || !prev.trim().length
          ? chunk
          : `${prev.replace(/\s+$/, '')}\n${chunk}`;
      applyValue(next);
    }
    if (composerInsert.images?.length && setImages) {
      const nextImgs = composerInsert.images.map((im, i) => ({
        ...im,
        id: im.id || `img-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
        data: im.data,
        mimeType: im.mimeType,
        ...(im.name ? { name: im.name } : {}),
        ...(typeof im.size === 'number' ? { size: im.size } : {}),
        url: im.url || `data:${im.mimeType};base64,${im.data}`
      }));
      setImages((previous) => [
        ...previous,
        ...nextImgs.filter((image) => !previous.some((old) => old.id === image.id))
      ]);
    }
    clearComposerInsert();
    requestAnimationFrame(() => {
      const ed = editableRef.current;
      if (!ed) return;
      ed.focus();
      ed.setCaret(ed.getText().length);
    });
  }, [composerInsert, clearComposerInsert, draftBucket, applyValue, setImages, requireTarget, onTargetedInsert]);

}
