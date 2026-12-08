import type { MobileMessagePart } from '../../../packages/mobile-protocol';
import type { DisplayItem } from '../../shared/displayItems';
import type { GuiMessagePart } from '../../shared/guiWorker';
import { t } from '../../shared/i18n';
import type { ChatDisplayPart, PlanCard } from '../../shared/types';
import type { TurnChanges } from '../../shared/turnChanges';
import { collectEnvSecrets, redactSecrets } from '../redactSecrets';
import type { MobileTranscriptMedia } from './transcriptMedia';

const PART_BUDGET = 96 * 1024;
const MAX_PARTS = 96;
const BODY_LIMIT = 64 * 1024;

type Part = GuiMessagePart | ChatDisplayPart;
type Anchor = { partIndex?: number; part: MobileMessagePart };

interface RichPartsOptions {
  parts?: readonly Part[];
  fallbackText: string;
  thinking?: string;
  anchors: readonly Anchor[];
  turnChanges?: TurnChanges;
  plan?: PlanCard;
  displayItems?: readonly DisplayItem[];
  error?: string;
  retryHint?: string;
  aborted?: boolean;
  queued?: boolean;
  outputNotice?: 'length' | 'reasoning-only';
  generatedImages?: boolean;
}

function clipTranscript(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '')}…`;
}

function safeDetail(text: string | undefined, limit: number): string | undefined {
  return text ? clipTranscript(redactSecrets(text, collectEnvSecrets(process.env)), limit) : undefined;
}

function toolPart(part: Extract<Part, { kind: 'tool' }>, media: MobileTranscriptMedia,
  generatedImages: boolean): Extract<MobileMessagePart, { kind: 'tool' }> {
  const tool = 'tool' in part ? part.tool : part.toolCall;
  const output = 'tool' in part ? part.tool.output : part.toolCall.result;
  const source = generatedImages && /^image[_\s.-]?generation$/i.test(tool.name) && typeof tool.input?.savedPath === 'string'
    ? tool.input.savedPath : undefined;
  if (source) media.generated(tool.name, tool.id, source);
  if ('toolCall' in part) media.terminalCapture(tool.id, part.toolCall.previewPath);
  const structuredInput = tool.input && (source ? { ...tool.input, savedPath: undefined } : tool.input);
  const rawInput = structuredInput ? JSON.stringify(structuredInput, null, 2) : 'toolCall' in part ? part.toolCall.arguments : undefined;
  const rawOutput = source && output ? output.split(source).join('[图片]') : output;
  const duration = 'tool' in part ? part.tool.durationMs : undefined;
  return { kind: 'tool', id: clipTranscript(tool.id, 256), name: safeDetail(tool.name, 240) || t('工具'), status: tool.status,
    input: safeDetail(rawInput, 6_000), output: safeDetail(rawOutput, 8_000), patch: safeDetail(tool.patch, 12_000),
    ...(typeof duration === 'number' && Number.isFinite(duration) ? { durationMs: duration } : {}) };
}

function additionalParts(options: RichPartsOptions, media: MobileTranscriptMedia): MobileMessagePart[] {
  const parts: MobileMessagePart[] = [];
  const markdown = safeDetail(options.plan?.markdown && media.markdown(options.plan.markdown), 12_000);
  if (options.plan) parts.push({ kind: 'plan', status: options.plan.status,
    markdown, steps: options.plan.steps.slice(0, 32).map(step => ({
      step: step.step, text: safeDetail(step.text, 512) ?? '', completed: step.completed
    })) });
  if (options.turnChanges?.state === 'ready' && options.turnChanges.files.length) parts.push({ kind: 'changes', state: options.turnChanges.state, files: options.turnChanges.files.slice(0, 40).map(file => ({
    path: safeDetail(file.path, 240) ?? '', kind: file.kind, added: file.added, removed: file.removed
  })) });
  if (options.retryHint) parts.push({ kind: 'notice', tone: 'info', text: safeDetail(options.retryHint, 500) ?? '' });
  if (options.queued) parts.push({ kind: 'notice', tone: 'info', text: t('已排队') });
  if (options.outputNotice === 'length') parts.push({ kind: 'notice', tone: 'info', text: t('回复达到长度限制') });
  if (options.outputNotice === 'reasoning-only') parts.push({ kind: 'notice', tone: 'info', text: t('此轮仅返回了思考过程') });
  return parts;
}

export function richTranscriptParts(options: RichPartsOptions, media: MobileTranscriptMedia): MobileMessagePart[] {
  const raw = options.parts?.length ? options.parts : [
    ...(options.thinking ? [{ kind: 'thinking' as const, text: options.thinking }] : []),
    ...(options.fallbackText ? [{ kind: 'text' as const, text: options.fallbackText }] : [])
  ];
  // Reserve the full question/approval payload. Cutting one of its options
  // would change what the mobile user can actually authorize or answer.
  const queue = [...options.anchors];
  const outcome: MobileMessagePart[] = [];
  if (options.error) outcome.push({ kind: 'notice', tone: 'error', text: safeDetail(options.error, 1_000) ?? '' });
  if (options.aborted) outcome.push({ kind: 'notice', tone: 'info', text: t('已停止'), outcome: 'stopped' });
  let budget = PART_BUDGET - JSON.stringify(queue).length - JSON.stringify(outcome).length;
  for (const item of (options.displayItems ?? []).slice(0, 8)) {
    queue.push({ partIndex: item.anchorPartIndex, part: { kind: 'notice', tone: 'info',
      text: item.kind === 'widget' ? t('交互部件可在桌面工作台查看。') : t('邮件详情可在桌面工作台查看。') } });
  }
  const anchorIndex = (anchor: Anchor) => Number.isInteger(anchor.partIndex) ? Math.max(0, Math.min(raw.length, anchor.partIndex!)) : raw.length;
  queue.sort((a, b) => anchorIndex(a) - anchorIndex(b));
  const result: MobileMessagePart[] = [];
  const append = (part: MobileMessagePart) => {
    const size = JSON.stringify(part).length;
    if (size > budget) return false;
    budget -= size;
    result.push(part);
    return true;
  };
  let nextAnchor = 0;
  let truncated = raw.length > MAX_PARTS;
  for (let index = 0; index < Math.min(raw.length, MAX_PARTS); index++) {
    while (nextAnchor < queue.length && anchorIndex(queue[nextAnchor]!) <= index) result.push(queue[nextAnchor++]!.part);
    const part = raw[index]!;
    const projected = part.kind === 'tool' ? toolPart(part, media, !!options.generatedImages)
      : { kind: part.kind, text: part.kind === 'text' ? clipTranscript(media.markdown(part.text), BODY_LIMIT) : (safeDetail(part.text, 6_000) ?? '') };
    if (projected.kind !== 'tool' && !projected.text) continue;
    if (!append(projected)) { truncated = true; break; }
  }
  while (nextAnchor < queue.length) result.push(queue[nextAnchor++]!.part);
  for (const part of additionalParts(options, media)) if (!append(part)) truncated = true;
  if (truncated) result.push({ kind: 'notice', tone: 'info', text: t('部分会话内容可在桌面工作台查看。') });
  result.push(...outcome);
  return result;
}
