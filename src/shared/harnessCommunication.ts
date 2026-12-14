import type { ChatRuntimeId } from './agentRuntimeCapabilities';
import type { AgentRuntimeEntry } from './types';

/** Adapter declarations only. No installation, credentials or live MCP access are inferred. */
interface GuiCommunication {
  bridge: 'sdk' | 'extension' | 'sdk-mcp' | 'stdio-mcp' | 'http-mcp';
  interrupt: 'steer' | 'interrupt-queue' | 'stop-then-wake';
  resume: 'native' | 'negotiated';
  waitPreempt: 'interject-snapshot' | 'snapshot' | 'idle';
}

const boundary = { interrupt: 'stop-then-wake', resume: 'native', waitPreempt: 'idle' } as const;
export const GUI_COMMUNICATION = {
  pi: { bridge: 'sdk', interrupt: 'steer', resume: 'native', waitPreempt: 'interject-snapshot' },
  claude: { bridge: 'sdk-mcp', interrupt: 'interrupt-queue', resume: 'native', waitPreempt: 'idle' },
  'codex-gui': { ...boundary, bridge: 'stdio-mcp', waitPreempt: 'snapshot' },
  acp: { ...boundary, bridge: 'stdio-mcp', resume: 'negotiated' },
  'pi-external': { ...boundary, bridge: 'extension' },
  omp: { ...boundary, bridge: 'extension' },
  'muse-gui': { ...boundary, bridge: 'http-mcp' },
  'zcode-gui': { ...boundary, bridge: 'http-mcp' }
} as const satisfies Record<ChatRuntimeId, GuiCommunication>;

export function guiPreemption(runtime: ChatRuntimeId) {
  const mode = GUI_COMMUNICATION[runtime].waitPreempt;
  return { interject: mode === 'interject-snapshot', snapshot: mode !== 'idle' };
}

export function harnessCommunication(surface: 'gui' | 'cli', runtimeId: string, runtime?: AgentRuntimeEntry) {
  if (surface === 'gui') {
    if (!Object.hasOwn(GUI_COMMUNICATION, runtimeId)) return { bridge: 'unknown', wake: 'unknown' };
    return { ...GUI_COMMUNICATION[runtimeId as ChatRuntimeId], wake: 'idle', mail: 'declared' };
  }
  const bridge = (runtime?.integrations ?? runtime?.manifest?.integrations)?.mcp?.strategy;
  const builtin = runtime?.builtin && !runtime.manifest?.terminal;
  const native = builtin && (runtimeId === 'codex' || runtimeId === 'opencode');
  return {
    bridge: bridge ?? 'unknown', mail: bridge === 'unsupported' ? 'unsupported' : bridge ? 'requires-setup' : 'unknown',
    wake: native ? 'native-or-terminal' : builtin && runtimeId === 'cursor-cli' ? 'relaunch'
      : builtin && runtimeId === 'claude-code' ? 'channel-or-terminal' : 'terminal',
    interrupt: native && runtimeId === 'codex' ? 'steer-or-stop' : 'stop-then-wake',
    resume: runtime?.terminalResume ?? 'none',
    waitPreempt: native && runtimeId === 'codex' ? 'negotiated' : 'idle'
  };
}
