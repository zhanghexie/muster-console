import path from 'node:path';
import { app, type IpcMainInvokeEvent } from 'electron';
import { findHarnessCatalogEntry } from '../../shared/harnessCatalog';
import type { RuntimeNpmRequest } from '../../shared/runtimeNpmTools';
import { resolveAcpLaunch } from '../agentSession/drivers/acp/agents';
import { resolveUserClaudeExecutable } from '../agentSession/drivers/claude/claudeSdk';
import {
  clearCodexExecutableCache,
  resolveUserCodexExecutable,
  resolveUserCodexExecutableAsync
} from '../agentSession/drivers/codex/executable';
import { resolveExternalPiExecutable } from '../agentSession/drivers/externalPi/executable';
import type { AppContext } from '../context';
import { collectCredentialValues, collectEnvSecrets, redactSecrets } from '../redactSecrets';
import { readRuntimeAvailability } from '../runtime/availability';
import { manifestExecutable } from '../runtime/manifestLaunch';
import { runNpm, type RunNpm } from '../runtime/npmPlatform';
import { RuntimeNpmTools, type RuntimeNpmDefinition } from '../runtime/npmTools';
import { handle, ipcCaller, ownIpcResource } from './handle';

function definition(ctx: AppContext, key: string): RuntimeNpmDefinition | undefined {
  if (key.startsWith('manifest:')) {
    const manifest = ctx.runtimes.get(key.slice('manifest:'.length))?.manifest;
    if (!manifest?.npmPackage) return undefined;
    const commands = [manifest.terminal?.command, manifest.chat?.command].filter((item): item is string => !!item);
    const resolved = commands.flatMap(command => manifestExecutable(command) ?? []);
    return { packageName: manifest.npmPackage, commands, resolved };
  }
  if (!key.startsWith('product:')) return undefined;
  const product = findHarnessCatalogEntry(key.slice('product:'.length));
  if (!product?.npmPackage || ![product.cliRuntimeId, product.runtimeId].some(id => id && ctx.runtimes.get(id))) return undefined;
  const externalPi = product.runtimeId === 'pi-external' || product.runtimeId === 'omp' ? product.runtimeId : undefined;
  const override = externalPi && ctx.config.get().externalPi?.[externalPi]?.executable?.trim();
  if (override && path.isAbsolute(override)) return { packageName: product.npmPackage, commands: [override] };
  let executable: string | null | undefined;
  if (externalPi) executable = resolveExternalPiExecutable(externalPi);
  else if (product.id === 'codex') executable = resolveUserCodexExecutable({ allowSyncPathLookup: false });
  else if (product.id === 'claude') executable = resolveUserClaudeExecutable();
  else if (product.acpPresetId) {
    const launch = resolveAcpLaunch(product.acpPresetId);
    if ('executable' in launch) executable = launch.executable;
  }
  // Dev dependencies are bundled engine dependencies, even when npm has added their shims to PATH.
  const modules = path.join(app.getAppPath(), 'node_modules');
  const relative = executable && path.relative(modules, executable);
  const bundled = relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  return { packageName: product.npmPackage, commands: product.commands, resolved: executable && !bundled ? [executable] : [] };
}

export function registerRuntimeNpmIpc(ctx: AppContext): void {
  let codexOpsInFlight = 0;
  let codexApplyInFlight = 0;
  const runWithCodexPrewarm: RunNpm = async (platform, args, signal, onOutput) => {
    const isCodexInstall = codexApplyInFlight > 0 && args[0] === 'install';
    const isCodexOp = codexOpsInFlight > 0 || isCodexInstall;
    try {
      return await runNpm(platform, args, signal, onOutput);
    } finally {
      if (isCodexInstall) {
        clearCodexExecutableCache();
        await resolveUserCodexExecutableAsync().catch(() => null);
      } else if (isCodexOp) {
        await resolveUserCodexExecutableAsync().catch(() => null);
      }
    }
  };
  const tools = new RuntimeNpmTools({
    getDefinition: id => definition(ctx, id),
    redact: text => redactSecrets(text, [...collectEnvSecrets(process.env), ...collectCredentialValues(ctx.config.get())]),
    run: runWithCodexPrewarm
  });
  ownIpcResource(() => tools.close());
  const desktop = (event: IpcMainInvokeEvent) => {
    const caller = ipcCaller(event);
    if (caller.kind !== 'desktop') throw new Error('npm runtime management requires desktop Settings');
    return caller;
  };
  handle('runtimes:npmStatus', async (event, id: string) => {
    desktop(event);
    if (id === 'product:codex') await resolveUserCodexExecutableAsync();
    if (id !== 'product:codex') return tools.read(id);
    codexOpsInFlight++;
    try {
      return await tools.read(id);
    } finally {
      codexOpsInFlight--;
    }
  });
  handle('runtimes:npmApply', async (event, request: RuntimeNpmRequest) => {
    const caller = desktop(event);
    const isCodex = request?.id === 'product:codex';
    if (isCodex) await resolveUserCodexExecutableAsync();
    if (isCodex) {
      codexOpsInFlight++;
      codexApplyInFlight++;
    }
    let result;
    try {
      result = await tools.apply(request, progress => {
        caller.sendEvent?.('runtimes:npmProgress', progress);
      });
    } finally {
      if (isCodex) {
        codexOpsInFlight--;
        codexApplyInFlight--;
      }
    }
    if (result.operation?.phase === 'succeeded') {
      if (isCodex) {
        clearCodexExecutableCache();
        await resolveUserCodexExecutableAsync().catch(() => null);
      }
      void readRuntimeAvailability(ctx, { force: true }).then(
        () => ctx.getWindow()?.webContents.send('runtimes:availabilityChanged', {}),
        error => console.warn('[runtimes:npm] Availability refresh failed:', (error as Error).message)
      );
    }
    return result;
  });
}
