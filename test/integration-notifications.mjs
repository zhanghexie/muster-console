import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'integration-notifications-'));
try {
  const compile = createSharedCompiler(process.cwd(), tmp);
  const { buildSchedulerIntegrationNotice, buildIntegrateFailNotifyPush } =
    await import(pathToFileURL(compile('shared/integrateNotifications.ts')).href);
  const session = { workspaceId: 'ws-1', sessionId: 'sess-1', sessionName: '修登录' };
  const merged = buildSchedulerIntegrationNotice({ ...session, target: ' release ', note: ' 已验证 ' });
  assert.deepEqual(merged, {
    ...session, label: '调度合入', kind: 'info',
    text: '调度已合入「修登录」→ release（已验证）',
    updateKey: 'integrate:sess-1', update: true, toast: true
  });
  assert.equal(buildSchedulerIntegrationNotice(session).text, '调度已合入「修登录」');

  const failed = buildIntegrateFailNotifyPush({ ...session, reason: '主仓脏文件挡住合入' });
  assert.deepEqual(failed, {
    ...session, label: '合入失败', kind: 'error',
    text: '合入「修登录」失败：主仓脏文件挡住合入',
    updateKey: 'integrate-fail:sess-1', update: true, toast: true
  });
  const longFailure = buildIntegrateFailNotifyPush({ ...session, reason: 'x'.repeat(900) });
  assert.ok(longFailure.text.endsWith(`${'x'.repeat(800)}…`));
  assert.ok(!longFailure.text.includes('x'.repeat(801)));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('[ok] integration-notifications');
