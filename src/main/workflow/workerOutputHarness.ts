import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { getChatCapabilities, isChatRuntimeId } from '../../shared/agentRuntimeCapabilities';
import { t } from '../../shared/i18n';
import type { AppContext } from '../context';
import { harnessMcpTargets } from '../harnessIntegration/mcp';
import { inboundMcpLaunch } from '../inboundMcp/launch';
import { readInboundMcpSetupStatus } from '../inboundMcp/registrar';
import { userDataStorage } from '../runtimeKernel/storageRootResolver';

// These built-in terminal adapters report the native Stop hook through the authenticated status channel.
const terminalStopRuntimes = new Set(['claude-code', 'codex', 'cursor-cli']);

export function workflowOutputHarnessIssue(ctx: AppContext, runtimeId: string, requireContinuation = false): string | undefined {
  const entry = ctx.runtimes?.get(runtimeId);
  const label = entry?.label ?? runtimeId;
  if (requireContinuation && !ctx.sessions.isChatRuntime(runtimeId)) {
    return t('Harness {{name}} 不支持确认同一会话中的定时续跑，请选择可恢复历史的 GUI Harness，或改为每次新建会话。', { name: label });
  }
  const incompatible = () => t('Harness {{name}} 无法确认工作流产物提交与回合结束，请为节点选择其他 Harness。', { name: label });
  if (entry?.enabled === false) return incompatible();
  if (ctx.sessions.isChatRuntime(runtimeId)) {
    return ctx.agentSessions && isChatRuntimeId(runtimeId) && getChatCapabilities(runtimeId).hostToolsAvailable !== false
      ? undefined : incompatible();
  }
  if (!entry?.builtin || !terminalStopRuntimes.has(runtimeId) || entry.integrations?.mcp?.strategy !== 'config-file') return incompatible();

  const storage = userDataStorage(app.getPath('userData'));
  const sandbox = process.env.MUSTER_SANDBOX === '1';
  const home = sandbox ? storage.resolve('app', 'capability-home') : os.homedir();
  const targets = harnessMcpTargets([entry], { homeDir: home,
    ...(sandbox ? { configDir: path.join(home, '.config'), env: {} } : {}) });
  const configured = readInboundMcpSetupStatus(inboundMcpLaunch(), {
    files: targets.files, ownershipFile: storage.file('inbound-mcp-managed'),
    legacyTrustedFingerprint: ctx.config.get().inboundMcpTrust?.fingerprint
  });
  if (configured.engines.length && configured.engines.every(engine => engine.state === 'configured')) return;
  return t('Harness {{name}} 的宿主 MCP 未就绪，请在能力管理中修复 CLI 宿主 MCP，或为节点选择其他 Harness。', { name: label });
}

export function isWorkflowTerminalStop(runtimeId: string | undefined, activity: { kind: string; event?: string } | undefined): boolean {
  return !!runtimeId && terminalStopRuntimes.has(runtimeId) && activity?.kind === 'idle' && activity.event === 'stop';
}
