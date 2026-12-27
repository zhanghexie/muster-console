import { t } from './i18n';
import type { BoardQueue } from './boardNext';

export function queueLabel(queue: BoardQueue): string {
  return [
    queue.queued ? t('{{n}} 项排队中', { n: queue.queued }) : '',
    queue.starting ? t('{{n}} 项启动中', { n: queue.starting }) : ''
  ].filter(Boolean).join(' · ');
}
