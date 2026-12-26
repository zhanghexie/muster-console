import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const parent = path.resolve(os.tmpdir());
const temp = fs.mkdtempSync(path.join(parent, 'worker-delivery-'));
const compile = createSharedCompiler(process.cwd(), path.join(temp, 'compiled'));
const load = filename => import(pathToFileURL(compile(filename)).href);
const { WorkerDeliveryService, readWorkerDeliveryReport } = await load('main/tasks/workerDelivery.ts');
const { deliverAgentMessage } = await load('main/messages/deliver.ts');
const { attachMailboxWakes } = await load('main/messages/wake.ts');
const storage = await load('main/metaAgent/messageStore.ts');
storage.setAgentMessagesUserDataDir(path.join(temp, 'data'));
const workspaceId = 'team';
const sessions = new Map();
const listener = () => () => {};
const ctx = {
  sessions: {
    peek: id => sessions.get(id), get: id => sessions.get(id), list: () => [...sessions.values()],
    onLifecycle: listener, onPhaseFlip: listener, onSessionRemoved: listener, isChatRuntime: () => true,
    broadcastMessagesChanged() {},
    updateWorkerDelivery(id, assignmentId, update) {
      const session = sessions.get(id);
      const previous = session.workerDelivery?.assignmentId === assignmentId ? session.workerDelivery : { assignmentId };
      session.workerDelivery = update(previous);
      return true;
    }
  },
  workspaces: { list: () => [{ id: workspaceId, path: temp }] },
  resolveBubbleWorkspaceId: () => workspaceId,
  getWindow: () => null
};
const service = new WorkerDeliveryService(ctx);
ctx.workerDelivery = service;
const mailbox = attachMailboxWakes(ctx);
const detach = service.attach();
function worker(id, meta) {
  const session = { id, name: id, workspaceId, createdAt: 1, type: 'terminal', lifecycle: 'working', runtime: 'pi', meta };
  sessions.set(id, session);
  return session;
}
const declareDone = session => { session.phase = { value: 'done', source: 'model', ts: Date.now() }; };
const settle = (session, status = 'completed', error = undefined) => service.observeGuiTurn(session.id, () => ({
  messageId: 'reply-' + session.id, status, error, finishedAt: Date.now()
}));
const ledger = () => storage.readAgentMessageLedger('', workspaceId).messages;
const notices = () => ledger().filter(message => message.from === 'host');
const until = async predicate => {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('worker delivery condition did not settle');
};
const handoff = (session, key) => deliverAgentMessage(ctx, {
  from: session.id, to: 'scheduler', kind: 'handoff', workspaceId,
  idempotencyKey: key, subject: 'Report', text: 'Saved results'
});

try {
  const regular = worker('ordinary-worker', { workerCompletionNotice: 'enabled' });
  declareDone(regular);
  assert.equal(notices().length, 0, 'the worker can finish the same response before notifying');
  settle(regular);
  settle(regular);
  await until(() => notices().length === 1);
  assert.match(notices()[0].text, /ordinary-worker.*待验收/);
  const late = await handoff(regular, 'late');
  assert.equal(ledger().find(message => message.id === late.messageId).meta.digest, true, 'a late formal result folds into the existing receipt');
  assert.equal((await handoff(regular, 'late')).messageId, late.messageId, 'idempotent retries preserve the wake policy');
  assert.deepEqual(readWorkerDeliveryReport(ctx, regular.id, late.messageId), { subject: 'Report', text: 'Saved results' });
  assert.throws(() => readWorkerDeliveryReport(ctx, regular.id, 'different-message'), /associated/);
  assert.equal(ledger().find(message => message.id === late.messageId).read, false, 'desktop review is independent of AI read receipts');

  const silent = worker('background-worker', { workerCompletionNotice: 'silent' });
  declareDone(silent);
  settle(silent);
  assert.equal(notices().length, 1, 'silent assignments consume no additional scheduler round');

  const timedOut = worker('timed-out-worker', { workerCompletionNotice: 'enabled' });
  declareDone(timedOut);
  settle(timedOut, 'error', 'Request timed out');
  assert.equal(timedOut.workerDelivery.turn.status, 'timed-out');
  assert.equal(notices().length, 1, 'a timeout after declaring done cannot send a success receipt');

  const reportWorker = worker('report-worker', { workflowRunId: 'wf-team', workflowNodeId: 'report', workflowAttemptId: 'report:1' });
  const report = await handoff(reportWorker, 'report');
  settle(reportWorker, 'error', 'Request timed out');
  assert.equal(reportWorker.workerDelivery.turn.status, 'timed-out');
  assert.equal(reportWorker.workerDelivery.mail.messageId, report.messageId);
  await service.publishWorkflow({ workspaceId, runId: 'wf-team', nodeId: 'report', attemptId: 'report:1', sessionId: reportWorker.id });
  assert.equal(notices().length, 1, 'an existing handoff serves as the completion receipt');

  reportWorker.meta = { ...reportWorker.meta, workflowAttemptId: 'report:2' };
  const output = { workspaceId, runId: 'wf-team', nodeId: 'report', attemptId: 'report:2', sessionId: reportWorker.id, summary: 'Complete' };
  await service.publishWorkflow(output);
  await service.publishWorkflow(output);
  assert.equal(notices().length, 2, 'a new attempt has its own single workflow delivery receipt');
  assert.equal(reportWorker.workerDelivery.mail, undefined);
  assert.equal(reportWorker.workerDelivery.workflowOutput.attemptId, 'report:2');
  console.log('worker-delivery: durable receipts, handoff mail, retry scoping and turn failures passed');
} finally {
  await detach();
  mailbox();
  await mailbox.drain();
  storage.resetMessageStoreChainsForTest();
  if (path.dirname(temp) === parent && path.basename(temp).startsWith('worker-delivery-')) {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
