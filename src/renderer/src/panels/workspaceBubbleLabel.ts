import type { BubbleState } from '../../../shared/types';
import { t } from '../../../shared/i18n';

type BubbleStatus = { text: string; icon: 'working' | 'waiting' | 'error' };

export function resolveBubbleStatus(live?: BubbleState): BubbleStatus | undefined {
  if (!live || live.status === 'idle') return undefined;
  if (live.status === 'error') return { text: t('操作失败'), icon: 'error' };

  const text = live.text.trim();
  if (!text) return undefined;
  return { text, icon: live.status === 'confirm' ? 'waiting' : 'working' };
}
