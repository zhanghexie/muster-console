import { composerObjectReferences } from '../../shared/composerObjectReferences';
import { t } from '../../shared/i18n';
import { hasWorkerModelMentions } from '../../shared/workerModelMention';

// Check the original draft. Once a local file or reference has been resolved it
// can look like ordinary text and is no longer safe to relay to another host.
export function isDeviceTaskText(text: string): boolean {
  return !hasWorkerModelMentions(text) && !composerObjectReferences(text).length;
}

export const deviceTextError = () => new Error(t('跨设备任务仅支持文本，请在远程工作区处理本机附件或会话引用。'));
