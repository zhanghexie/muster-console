import { t } from './i18n';

export type SessionEventWriteReason = 'disk-full' | 'permission' | 'read-only' | 'quota' | 'io';

export type SessionEventWriteFault = {
  reason: SessionEventWriteReason;
  code: string;
  pendingBytes: number;
  updatedAt: number;
  storage: 'pending' | 'saved' | 'unknown';
  /** Set once the host has ended the logical turn and requested engine retirement. */
  cleanup?: 'pending' | 'released' | 'failed' | 'unknown';
  /** The worktree has moved, while the original writer still owns the backlog. */
  resumedTo?: string;
};

export function canAttemptSessionEventWriteRecovery(fault: SessionEventWriteFault): boolean {
  return !fault.resumedTo && (fault.cleanup === 'released' || fault.cleanup === 'unknown');
}

export function sessionEventWriteTitle(reason: SessionEventWriteReason): string {
  switch (reason) {
    case 'disk-full': return t('会话记录写入失败：磁盘空间不足');
    case 'permission': return t('会话记录写入失败：没有写入权限');
    case 'read-only': return t('会话记录写入失败：存储卷只读');
    case 'quota': return t('会话记录写入失败：存储配额已用尽');
    case 'io': return t('会话记录写入失败：存储错误');
  }
}

export function sessionEventWriteRemedy(reason: SessionEventWriteReason): string {
  switch (reason) {
    case 'disk-full': return t('请在工作台数据所在的磁盘释放空间。可将其他文件移到有空间的磁盘，或到「设置 → 其他 → 本机存储」查看可回收清单。');
    case 'permission': return t('请恢复当前账户对工作台数据目录的写入权限。');
    case 'read-only': return t('请将工作台数据所在的存储卷恢复为可写。');
    case 'quota': return t('请释放配额内的空间或请管理员提高配额。');
    case 'io': return t('请检查工作台数据所在的磁盘和诊断日志。');
  }
}

export function sessionEventWriteGuidance(fault: SessionEventWriteFault): string {
  const pending = `${sessionEventWriteRemedy(fault.reason)} ${t('工作台会自动重试写入，请保持应用打开。')}`;
  if (fault.resumedTo) {
    return `${t('已带上下文续作到会话 {{id}}。', { id: fault.resumedTo })} ${fault.storage === 'unknown'
      ? t('旧会话退出时仍有记录未确认保存。请查看已有记录。') : pending}`;
  }
  if (fault.cleanup === 'failed') return fault.storage === 'pending'
    ? `${sessionEventWriteRemedy(fault.reason)} ${t('无法确认引擎已停止。请保持工作台打开，等记录保存后检查诊断。')}`
    : t('无法确认引擎已停止。请检查诊断并重启工作台后再续作。');
  if (fault.cleanup === 'unknown') return t('上次退出时未确认引擎已停止。请核对残留进程和已有记录，再带上下文续作。');
  if (fault.storage === 'unknown') return t('上次退出时仍有记录未确认保存。请查看已有记录，再带上下文续作。');
  if (fault.storage === 'saved') return fault.cleanup === 'pending'
    ? t('积压记录已保存，正在等待引擎退出。')
    : t('积压记录已保存，可以带上下文续作。');
  if (fault.cleanup === 'released') return `${pending} ${t('可以尝试带上下文续作。')}`;
  if (fault.cleanup === 'pending') return `${pending} ${t('正在等待引擎退出。')}`;
  return `${pending} ${t('可等待宿主结束回合，或手动中断。')}`;
}
