/**
 * 桌面 preload 的 `window.api` 位置参数 → 网关 invoke 单对象 payload 的打包表。
 *
 * 桌面调用是多位置参数、preload/主进程收单对象。漏打包会让 handler 解构出的
 * 字段全为 undefined——GUI 聊天消息静默发不出去 / 忙时误插话的根因。
 * 已迁移的方法与 preload 共用 ipcRequests 或 agentSessionIpc 的编码器。
 * test/web-api-packing.mjs 核对字段，test/unit/web-ipc-transport.spec.ts 验证实际传输。
 */

import { abortPayload, planActionPayload, recallAbortedPayload, sessionPayloads } from './agentSessionIpc';
import { extensionPackagePayload, extensionRefreshFlag, invokeChannels, preflightPayload, turnDiffPayload } from './ipcRequests';

export type ArgPacker = (args: unknown[]) => unknown[];

/** 第 4 参是可选 opts 对象时并进 payload（与 preload `...opts` 语义一致） */
function withOpts(base: Record<string, unknown>, opts: unknown): Record<string, unknown> {
  return { ...base, ...(opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {}) };
}

// Web's dynamic proxy erases the positional tuple. The main handler still validates untrusted input.
function singlePayload<A extends unknown[]>(encode: (...args: A) => unknown): ArgPacker {
  return args => [encode(...args as A)];
}

export const ARG_PACKERS: Record<string, ArgPacker> = {
  [invokeChannels['turnChanges.diff']]: singlePayload(turnDiffPayload),
  [invokeChannels['extensionCenter.list']]: singlePayload(extensionRefreshFlag),
  [invokeChannels['extensionCenter.install']]: singlePayload(extensionPackagePayload),
  [invokeChannels['extensionCenter.uninstall']]: singlePayload(extensionPackagePayload),
  [invokeChannels['runtimes.preflight']]: singlePayload(preflightPayload),
  'agentSession:send': (a) => [withOpts({ sessionId: a[0], text: a[1], images: a[2] }, a[3])],
  'agentSession:setMode': singlePayload(sessionPayloads.setMode),
  'agentSession:setNativeConfig': singlePayload(sessionPayloads.setNativeConfig),
  'agentSession:setPiMode': singlePayload(sessionPayloads.setPiMode),
  'agentSession:setModel': (a) => [{ sessionId: a[0], model: a[1], ...(a[2] !== undefined ? { expected: a[2] } : {}) }],
  'agentSession:setThinking': singlePayload(sessionPayloads.setThinking),
  'agentSession:setModelParameters': singlePayload(sessionPayloads.setModelParameters),
  'agentSession:planAction': singlePayload(planActionPayload),
  'agentSession:abort': singlePayload(abortPayload),
  'agentSession:recallAborted': singlePayload(recallAbortedPayload),
  'agentSession:cancelQueued': singlePayload(sessionPayloads.cancelQueued),
  'agentSession:editQueued': singlePayload(sessionPayloads.editQueued),
  'agentSession:reorderQueued': singlePayload(sessionPayloads.reorderQueued),
  'agentSession:fork': singlePayload(sessionPayloads.fork),
  'codex:listModels': singlePayload(sessionPayloads.listCodexModels),
};

/** 有打包器则打包，否则原样位置参数（与 preload 单参/无参通道一致） */
export function packInvokeArgs(channel: string, args: unknown[]): unknown[] {
  const pack = ARG_PACKERS[channel];
  return pack ? pack(args) : args;
}
