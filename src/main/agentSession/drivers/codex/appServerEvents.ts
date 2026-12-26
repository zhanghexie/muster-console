import { TURN_FILE_LIMIT } from '../../../../shared/turnChanges';
import { acceptGeneratedImagePath, generatedImagesRootFor } from './generatedImageRef';

/** Codex app-server v0.166 item notifications projected to the Host event vocabulary. */
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const str = (value: unknown): string => typeof value === 'string' ? value : '';
/** Image generation arrives as an `imageGeneration` item or an `extension` item with this kind. */
const IMAGE_GENERATION_EXTENSION_KIND = 'image_gen.generation';

function isImageGeneration(kind: string, item: RecordValue): boolean {
  if (kind === 'imageGeneration') return true;
  if (kind !== 'extension' && kind !== 'Extension') return false;
  return (str(item.kind) || str(object(item.extension).kind)) === IMAGE_GENERATION_EXTENSION_KIND;
}

export class CodexAppServerEventMapper {
  private readonly text = new Map<string, string>();
  private readonly thinking = new Map<string, string>();
  private readonly toolInputs = new Map<string, RecordValue>();
  private readonly startedTools = new Set<string>();
  private readonly fileChanges = new Map<string, RecordValue[]>();
  private readonly fileReviewEnabled: boolean;
  private fileDiffBytes = 0;
  private fileCoverageWarning = false;
  /** Codex 生成图片的落盘根目录：只有根内真实文件路径能进 Host 事件。 */
  private readonly generatedImagesRoot: string;
  private imagePathRejected = false;
  private pendingWarning?: RecordValue;

  constructor(options: { generatedImagesRoot?: string; fileReviewEnabled?: boolean } = {}) {
    this.generatedImagesRoot = options.generatedImagesRoot ?? generatedImagesRootFor(process.env);
    this.fileReviewEnabled = options.fileReviewEnabled !== false;
  }

  input(itemId: string): RecordValue { return this.toolInputs.get(itemId) ?? {}; }

  map(method: string, params: RecordValue): unknown[] {
    const itemId = str(params.itemId);
    if ((this.text.size + this.thinking.size + this.toolInputs.size) > 4096) throw new Error('Codex 回合条目数量超限');
    if (method === 'item/agentMessage/delta' && itemId) {
      const next = (this.text.get(itemId) ?? '') + str(params.delta);
      if (next.length > 4 * 1024 * 1024) throw new Error('Codex 消息超限');
      this.text.set(itemId, next);
      return [{ type: 'item.updated', item: { type: 'agent_message', id: itemId, text: next } }];
    }
    if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && itemId) {
      const next = (this.thinking.get(itemId) ?? '') + str(params.delta);
      if (next.length > 4 * 1024 * 1024) throw new Error('Codex 思考输出超限');
      this.thinking.set(itemId, next);
      return [{ type: 'item.updated', item: { type: 'reasoning', id: itemId, text: next } }];
    }
    if (method === 'item/reasoning/summaryPartAdded' && itemId && Number(params.summaryIndex) > 0) {
      const next = `${this.thinking.get(itemId) ?? ''}\n\n`;
      this.thinking.set(itemId, next);
      return [{ type: 'item.updated', item: { type: 'reasoning', id: itemId, text: next } }];
    }
    if (method === 'item/commandExecution/outputDelta' && itemId && str(params.delta)) {
      if (!this.startedTools.has(itemId)) return [{ type: 'app.warning', message: 'Codex 工具输出早于对应工具开始事件，已忽略该片段' }];
      return [{ type: 'app.tool-progress', toolCallId: itemId, delta: str(params.delta) }];
    }
    if (method === 'item/fileChange/patchUpdated' && itemId && Array.isArray(params.changes)) {
      const changes = this.rememberFileChanges(itemId, params.changes);
      return this.withFileWarning({ type: 'item.updated', item: { type: 'file_change', id: itemId, changes, status: 'in_progress' } });
    }
    if (method !== 'item/started' && method !== 'item/completed') return [];
    const item = object(params.item), id = str(item.id), kind = str(item.type);
    if (!id) return [];
    const completed = method === 'item/completed';
    if (kind === 'agentMessage' || kind === 'plan') {
      const final = str(item.text) || this.text.get(id) || '';
      this.text.set(id, final);
      return [{ type: method === 'item/started' ? 'item.started' : 'item.completed', item: { type: 'agent_message', id, text: final } }];
    }
    if (kind === 'reasoning') return [];
    let converted: RecordValue | undefined;
    if (kind === 'commandExecution') {
      converted = { type: 'command_execution', id, command: str(item.command), aggregated_output: str(item.aggregatedOutput),
        exit_code: typeof item.exitCode === 'number' ? item.exitCode : null,
        status: item.status === 'failed' || item.status === 'declined' ? 'failed' : completed ? 'completed' : 'in_progress' };
      this.toolInputs.set(id, { command: str(item.command), cwd: str(item.cwd) });
    } else if (kind === 'fileChange') {
      const changes = this.rememberFileChanges(id, Array.isArray(item.changes) ? item.changes : []);
      converted = { type: 'file_change', id, changes, status: item.status === 'failed' || item.status === 'declined' ? 'failed' : completed ? 'completed' : 'in_progress' };
    } else if (kind === 'mcpToolCall') {
      converted = { type: 'mcp_tool_call', id, server: str(item.server), tool: str(item.tool), arguments: item.arguments,
        result: item.result, error: item.error, status: item.status === 'failed' ? 'failed' : completed ? 'completed' : 'in_progress' };
      this.toolInputs.set(id, { server: str(item.server), tool: str(item.tool), arguments: item.arguments });
    } else if (kind === 'webSearch') {
      converted = { type: 'web_search', id, query: str(item.query) };
    } else if (kind === 'imageView') {
      const path = str(item.path);
      if (!path || path.length > 1024) return [];
      // The native item has no status. If a provider supplies one, only count a successful completion.
      const failed = item.error || item.failure || (completed && item.status && item.status !== 'completed');
      converted = { type: 'read_image', id, path, status: failed ? 'failed' : completed ? 'completed' : 'in_progress' };
      this.toolInputs.set(id, { path });
    } else if (isImageGeneration(kind, item)) {
      const image = { ...object(item.extension), ...item };
      const revisedPrompt = str(image.revisedPrompt), rawSavedPath = str(image.savedPath), generationId = str(image.generationId);
      // 模型给的 savedPath 只是线索：必须落在 Codex 生图目录内的真实图片才透出
      const saved = rawSavedPath ? acceptGeneratedImagePath(rawSavedPath, this.generatedImagesRoot) : null;
      if (rawSavedPath && !saved && !this.imagePathRejected) {
        // 只提示一次：伪造/越界的路径不应逐条刷屏，但也不能静默丢弃让人误以为图片丢失
        this.imagePathRejected = true;
        this.pendingWarning = { type: 'app.warning', message: '生成图片路径不在 Codex 生成图片目录内，已仅保留摘要' };
      }
      const failure = str(image.failure) || str(object(image.failure).type) || str(object(image.failure).message);
      const failed = image.status === 'failed' || (completed && Boolean(failure));
      // The worker already projects image bytes into a reference summary; this
      // guard only stops an unexpected inline payload from reaching the Host.
      const raw = image.result;
      const result = typeof raw === 'string' ? (raw.length <= 4096 ? raw : '[Image omitted from host event]') : '';
      converted = { type: 'image_generation', id, status: failed ? 'failed' : completed ? 'completed' : 'in_progress',
        ...(revisedPrompt ? { revisedPrompt } : {}), ...(saved ? { savedPath: saved } : {}),
        ...(generationId ? { generationId } : {}), ...(result ? { result } : {}), ...(failure ? { failure } : {}) };
      this.toolInputs.set(id, { ...(revisedPrompt ? { prompt: revisedPrompt } : {}), ...(saved ? { savedPath: saved } : {}) });
    }
    if (converted && !completed) this.startedTools.add(id);
    if (completed) this.startedTools.delete(id);
    if (!converted) return this.takeWarning([]);
    return this.takeWarning(this.withFileWarning({ type: completed ? 'item.completed' : 'item.started', item: converted }));
  }

  /** 把一次性警告插到本批事件前面（与 withFileWarning 一样只发一次）。 */
  private takeWarning(events: unknown[]): unknown[] {
    const warning = this.pendingWarning;
    if (!warning) return events;
    this.pendingWarning = undefined;
    return [warning, ...events];
  }

  private withFileWarning(event: unknown): unknown[] {
    if (!this.fileCoverageWarning) return [event];
    this.fileCoverageWarning = false;
    return [{ type: 'app.review-warning', message: '引擎差异达到大小上限，部分改动未记录' }, event];
  }

  private rememberFileChanges(id: string, incoming: unknown[]): RecordValue[] {
    const files = new Map((this.fileChanges.get(id) ?? []).map(change => [str(change.path), change]));
    let bytes = this.fileDiffBytes;
    if (incoming.length > 201) this.fileCoverageWarning = true;
    for (const value of incoming.slice(0, 201)) {
      const change = object(value), file = str(change.path), rawKind = object(change.kind);
      if (!file || file.length > 4096) { this.fileCoverageWarning = true; continue; }
      if (!files.has(file) && files.size >= 201) { this.fileCoverageWarning = true; continue; }
      const kind = typeof change.kind === 'string' ? change.kind : str(rawKind.type);
      const movePath = str(rawKind.move_path) || str(rawKind.movePath);
      const previous = files.get(file) ?? {};
      const next: RecordValue = { ...previous, path: file, kind: kind || previous.kind || 'update', ...(movePath ? { movePath } : {}) };
      if (this.fileReviewEnabled && typeof change.diff === 'string' && change.diff) {
        const oldBytes = typeof previous.diff === 'string' ? Buffer.byteLength(previous.diff) : 0;
        const size = Buffer.byteLength(change.diff);
        bytes -= oldBytes;
        if (size <= TURN_FILE_LIMIT && bytes + size <= 2 * 1024 * 1024) { next.diff = change.diff; delete next.diffOmitted; bytes += size; }
        else { delete next.diff; next.diffOmitted = true; }
      }
      files.set(file, next);
    }
    const changes = [...files.values()];
    this.fileDiffBytes = bytes;
    this.fileChanges.set(id, changes);
    this.toolInputs.set(id, { changes });
    return changes;
  }
}
