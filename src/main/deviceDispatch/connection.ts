import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { t } from '../../shared/i18n';
import type { SessionMeta } from '../../shared/types';
import { workerTaskMessageId } from '../../shared/workerDelivery';
import type { AppContext } from '../context';
import { AsyncEventQueue } from '../agentSession/drivers/eventQueue';
import type { GuiDriverStreamEvent, GuiRuntimeConnection } from '../agentSession/types';
import { resolveSessionTarget } from '../sessions/targets';
import { SshNotice } from '../sshWorkspace/profiles';
import { assertDefaultCheckout, checkout, cleanCheckout, importResult, treeHead } from './repository';
import { DeviceOffline, type DeviceCommand, type DeviceResponse } from './protocol';

const unconfirmed = () => new SshNotice(t('未能确认远端执行结果，请核对原会话，避免重复派发。'));
type Active = { scope: { job: string; base: string; checkout: string; turn: string }; stop: AbortController; sent: boolean };

/** The coordinating host owns history, review and the board. It never opens a local model driver for this session. */
export function deviceConnection(ctx: AppContext, session: SessionMeta): GuiRuntimeConnection {
  const binding = session.deviceExecution;
  const dispatch = ctx.deviceDispatch;
  if (!dispatch || !binding || session.id !== binding.job || !session.workspaceId) throw unconfirmed();
  const { profileId, job, base, checkout: target } = binding;
  const events = new AsyncEventQueue<GuiDriverStreamEvent>();
  let active: Active | undefined;
  let closed = false;
  const current = () => {
    const row = ctx.sessions.get(session.id);
    if (!row || row.archived || row.workspaceId !== session.workspaceId || row.deviceExecution?.job !== job ||
        row.deviceExecution.profileId !== profileId || row.deviceExecution.checkout !== target ||
        row.deviceExecution.base !== base || row.deviceExecution.source !== binding.source ||
        row.runtime !== session.runtime || ctx.deviceDispatch !== dispatch) throw unconfirmed();
    return row;
  };
  const alert = (text: string) => ctx.notify?.push({ workspaceId: session.workspaceId!, sessionId: session.id, sessionName: session.name,
    kind: 'error', text, toast: true, update: true, updateKey: 'device:' + job });
  async function execute(owner: Active, text: string, userMessageId?: string) {
    const { scope, stop: { signal } } = owner;
    const check = () => { signal.throwIfAborted(); return current(); };
    const source = await checkout(await resolveSessionTarget(ctx.config.get(), {
      workspaceId: session.workspaceId, capturedSource: current().sourceRoot
    }));
    if (source.id !== binding!.source) throw unconfirmed();
    const from = await treeHead(check(), base);
    if (!await cleanCheckout(check().worktreePath!)) throw new SshNotice(t('本机任务树有新的改动，已保留远端结果，请核对后重试。'));
    if (userMessageId === workerTaskMessageId(job)) {
      assertDefaultCheckout(ctx.config.get(), source);
      dispatch!.assertAssignment(session.workspaceId!, binding!);
    }
    check();
    let warned = false;
    const query = async (input: DeviceCommand): Promise<DeviceResponse> => {
      for (;;) {
        check();
        try {
          const result = await dispatch!.call(profileId, input);
          check();
          if (result.state === 'failed') throw new SshNotice(result.error);
          return result;
        } catch (error) {
          if (!(error instanceof DeviceOffline)) throw error;
          // Only status/result reads can be replayed. Never resubmit a possibly accepted turn.
          if (!warned) { alert(t('与 {{host}} 的连接中断，重新连接后将核对原任务。', { host: binding!.label })); warned = true; }
          await delay(2000, undefined, { signal, ref: false });
          if (input.action === 'start') input = { action: 'status', ...scope };
        }
      }
    };
    owner.sent = true;
    let status = await query({ action: 'start', ...scope, from, name: session.name.slice(0, 512), text });
    let displayed = '';
    let started = false;
    let attention = false;
    for (;;) {
      check();
      if (status.state === 'cancelled') { events.push({ type: 'turn-complete', cancelled: true }); return; }
      if (status.state === 'busy') throw new SshNotice(t('执行设备已满或会话正在运行，请稍后重试。'));
      if (!('text' in status)) throw unconfirmed();
      if (status.state !== 'starting' && !started) {
        started = true;
        if (userMessageId) events.push({ type: 'turn-started', userMessageId });
      }
      if (status.attention && !attention) alert(t('{{host}} 有待确认的问题，请打开远程工作区处理。', { host: binding!.label }));
      attention = !!status.attention;
      if (status.text.startsWith(displayed) && displayed !== status.text) {
        events.push({ type: 'text-delta', delta: status.text.slice(displayed.length) });
        displayed = status.text;
      }
      if (status.state === 'finished') break;
      await delay(1100, undefined, { signal, ref: false });
      status = await query({ action: 'status', ...scope });
    }
    const result = await query({ action: 'result', ...scope, from });
    if (result.state !== 'result' || result.from !== from) throw unconfirmed();
    await importResult(ctx.config, check, base, result);
    const live = check();
    if (result.dirty) throw new SshNotice(t('远端仍有未提交改动，已保留在远端任务树。请在远端核对，只有提交会回传。'));
    if (result.declaration && (!live.workerDelivery?.execution || live.workerDelivery.execution.inputId === userMessageId)) {
      ctx.sessions.setPhase(job, { value: result.declaration, source: 'model' });
    }
    events.push({ type: 'turn-complete' });
  }

  return {
    events,
    async send(text, images, _parameters, authority) {
      if (closed || active || images?.length || !authority?.forkIdentity) throw unconfirmed();
      const { userMessageId, assistantMessageId } = authority.forkIdentity;
      const turn = createHash('sha256').update(JSON.stringify([job, userMessageId ?? assistantMessageId])).digest('hex');
      const owner: Active = { scope: { job, checkout: target, base, turn }, sent: false, stop: new AbortController() };
      active = owner;
      void execute(owner, text, userMessageId).catch(error => {
        if (active !== owner || closed || owner.stop.signal.aborted) return;
        events.push({ type: 'error', message: error instanceof SshNotice ? error.message :
          t('任务交接未完成，远端结果已保留。请检查设备连接、工作树和提交。') });
      }).finally(() => {
        if (active === owner) active = undefined;
        if (!owner.sent) void dispatch.call(profileId, { action: 'release', job, checkout: target, base }).catch(() => {});
      });
    },
    async abort() {
      const owner = active;
      if (!owner) return;
      active = undefined;
      owner.stop.abort();
      if (owner.sent) {
        const ack = await dispatch.call(profileId, { action: 'abort', ...owner.scope });
        if (ack.state !== 'cancelled') throw unconfirmed();
      }
    },
    close() {
      closed = true;
      active?.stop.abort();
      active = undefined;
      events.close();
    }
  };
}
