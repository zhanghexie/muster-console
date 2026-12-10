import { app } from 'electron';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { MOBILE_ATTACHMENT_LIMITS } from '../../../packages/mobile-protocol';
import { attachmentDisplay } from '../../shared/attachmentDisplay';
import { normalizeAttachmentProcessing } from '../../shared/attachmentPolicy';
import type { Orchestrator } from '../agent/orchestrator';
import { attachmentDir, attachmentFileName, prepareAttachments } from '../attachments/service';
import { resolveLlmConfig } from '../config';
import type { AppContext } from '../context';
import type { MobileReceivedAttachment } from './uploads';

export function mobileAttachmentLimits(ctx: AppContext) {
  const fileMiB = normalizeAttachmentProcessing(ctx.config.get().attachmentProcessing).maxFileMB ?? 32;
  return { ...MOBILE_ATTACHMENT_LIMITS, maxFileBytes: Math.min(MOBILE_ATTACHMENT_LIMITS.maxFileBytes, fileMiB * 1048576) };
}

export function mobileAttachmentData(files: readonly MobileReceivedAttachment[]) {
  return files.map(({ id, name, mimeType, bytes }) => ({ id, name, mimeType, data: bytes.toString('base64') }));
}

export function validMobileAttachmentInput(ctx: AppContext, ids: readonly string[], files: readonly MobileReceivedAttachment[]): boolean {
  const limits = mobileAttachmentLimits(ctx);
  if (files.length !== ids.length || files.length > limits.maxFiles || new Set(ids).size !== ids.length) return false;
  let total = 0;
  for (const [index, file] of files.entries()) {
    if (ids[index] !== file.id || !Buffer.isBuffer(file.bytes) || file.bytes.length > limits.maxFileBytes) return false;
    total += file.bytes.length;
  }
  return total <= limits.maxTotalBytes;
}

export async function matchesMobileInput(previous: string, text: string, files: readonly MobileReceivedAttachment[], scope: string): Promise<boolean> {
  if (!files.length) return previous === text;
  const display = attachmentDisplay(previous);
  if (display.text !== text || display.attachments.length !== files.length) return false;
  try {
    const dir = await fs.realpath(attachmentDir(app.getPath('userData'), scope));
    for (const [index, file] of files.entries()) {
      const asset = display.attachments[index]!;
      if (asset.name !== attachmentFileName(file.name)) return false;
      const source = await fs.realpath(asset.sourcePath);
      if (path.dirname(source) !== dir || !/^(?:[a-f0-9]{12}|[a-f0-9]{64})-/.test(path.basename(source))) return false;
      const stat = await fs.stat(source);
      if (!stat.isFile() || stat.size !== file.bytes.length || !(await fs.readFile(source)).equals(file.bytes)) return false;
    }
    return true;
  } catch { return false; }
}

export async function prepareMobileSchedulerInput(ctx: AppContext, scheduler: Orchestrator, workspaceId: string,
  text: string, files: readonly MobileReceivedAttachment[], registerDiscard: (discard: () => void) => void) {
  const resolve = () => resolveLlmConfig(ctx.config.get(), scheduler.schedulerModelFor(workspaceId));
  const resolved = resolve();
  const modelCurrent = () => JSON.stringify(resolve()) === JSON.stringify(resolved);
  const config = ctx.config.get();
  const input = await prepareAttachments({ userData: app.getPath('userData'), scope: `scheduler:${workspaceId}`,
    tools: config.attachmentTools, processing: config.attachmentProcessing, workerFile: path.join(app.getAppPath(), 'out/main/attachments/worker.mjs'),
    text, attachments: mobileAttachmentData(files), model: resolved.model, api: resolved.provider.api || 'openai-completions', registerDiscard });
  return { ...input, modelCurrent };
}
