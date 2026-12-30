import { randomUUID } from 'node:crypto';
import { t } from '../../shared/i18n';
import type { SshWorkspaceChoice } from '../../shared/sshWorkspace';
import { inspectGateway } from './gateway';
import { SshNotice } from './profiles';
import type { Registration } from './registration';
import type { SshTransport } from './transport';

export interface Destination { record: Registration; workspaceId: string }
export const selectionExpired = () => new SshNotice(t('选择已过期或 SSH 已断开，请重新查找工作区。'));
export const instanceChanged = () => new SshNotice(t('原集序实例已停止或端口已变更。请先保存草稿并断开旧窗口，再重新查找。'));

/** Output is projected explicitly. No SSH credentials, workspace IDs or tickets enter history or renderer IPC. */
export async function findWorkspaces(transport: SshTransport, records: Registration[], signal: AbortSignal) {
  const choices: SshWorkspaceChoice[] = [];
  const destinations = new Map<string, Destination>();
  const results = await Promise.allSettled(records.map(record => inspectGateway(transport, record, signal)));
  signal.throwIfAborted();
  transport.closed.throwIfAborted();
  let failed = 0;
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') { failed++; continue; }
    const record = records[index];
    for (const item of result.value.workspaces) {
      const choiceId = randomUUID();
      choices.push({
        choiceId, name: item.name || item.path || t('未命名工作区'), path: item.path ?? '',
        webPort: record.port, active: result.value.activeWorkspaceId === item.id
      });
      destinations.set(choiceId, { record, workspaceId: item.id });
    }
  }
  if (!choices.length) {
    if (failed && failed === results.length) {
      if (results.length === 1 && results[0].status === 'rejected' && results[0].reason instanceof SshNotice) {
        throw results[0].reason;
      }
      throw new SshNotice(t('登记的集序实例均无法连接。请检查远端网页访问和 SSH 端口转发，或手动输入网址。'));
    }
    throw new SshNotice(t('远端集序还没有打开工作区。请在远端打开项目后重新查找。'));
  }
  return {
    choices, destinations,
    warning: failed ? t('部分集序实例无法连接，只显示已确认的工作区。') : undefined
  };
}
