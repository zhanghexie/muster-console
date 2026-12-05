import {
  MOBILE_ATTACHMENT_MAX_TOTAL_BYTES, MOBILE_ATTACHMENT_MAX_FILES,
  type MobileError, type MobileTarget, type MobileUploadAction
} from '../../../packages/mobile-protocol';

const HOST_STAGING_LIMIT = 2 * MOBILE_ATTACHMENT_MAX_TOTAL_BYTES;
const UPLOAD_EXPIRY_MS = 4 * 60_000;

export interface MobileReceivedAttachment {
  id: string;
  name: string;
  mimeType: string;
  bytes: Buffer;
}

interface StagedAttachment extends MobileReceivedAttachment {
  target: MobileTarget;
  written: number;
  held: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

type AttachmentLease = { files: readonly MobileReceivedAttachment[]; release(): void };

function sameTarget(a: MobileTarget, b: MobileTarget): boolean {
  return a.kind === b.kind && a.id === b.id;
}

export class MobileUploads {
  private readonly owners = new Map<object, Map<string, StagedAttachment>>();
  private reserved = 0;

  append(owner: object, upload: MobileUploadAction): MobileError | undefined {
    const chunk = Buffer.from(upload.data, 'base64');
    if (chunk.toString('base64') !== upload.data) {
      return { code: 'bad_request', message: '附件数据格式无效，请重新添加。' };
    }

    let files = this.owners.get(owner);
    let file = files?.get(upload.fileId);
    if (!file) {
      if (upload.offset !== 0) return { code: 'bad_request', message: '附件上传已失效，请重新发送。' };
      const peerBytes = files ? [...files.values()].reduce((total, item) => total + item.bytes.length, 0) : 0;
      if ((files?.size ?? 0) >= MOBILE_ATTACHMENT_MAX_FILES || peerBytes + upload.size > MOBILE_ATTACHMENT_MAX_TOTAL_BYTES) {
        return { code: 'busy', message: '待发送附件过多，请先发送或重新连接后再试。' };
      }
      if (this.reserved + upload.size > HOST_STAGING_LIMIT) {
        return { code: 'busy', message: '电脑正在接收其他附件，请稍后重试。' };
      }
      if (!files) {
        files = new Map();
        this.owners.set(owner, files);
      }
      file = {
        id: upload.fileId, target: upload.target, name: upload.name, mimeType: upload.mimeType,
        bytes: Buffer.alloc(upload.size), written: 0, held: false
      };
      this.reserved += file.bytes.length;
      files.set(file.id, file);
    }
    if (file.held) return { code: 'busy', message: '这份附件正在随消息发送。' };
    if (!sameTarget(file.target, upload.target) || file.name !== upload.name || file.mimeType !== upload.mimeType ||
        file.bytes.length !== upload.size || upload.offset > file.written ||
        upload.offset + chunk.length > file.bytes.length) {
      return { code: 'bad_request', message: '附件信息已变化，请重新添加。' };
    }
    if (upload.offset < file.written) {
      if (upload.offset + chunk.length > file.written || !file.bytes.subarray(upload.offset, upload.offset + chunk.length).equals(chunk)) {
        return { code: 'bad_request', message: '附件内容已变化，请重新添加。' };
      }
    } else {
      chunk.copy(file.bytes, upload.offset);
      file.written += chunk.length;
    }
    clearTimeout(file.timer);
    const staged = file;
    file.timer = setTimeout(() => this.discard(owner, staged), UPLOAD_EXPIRY_MS);
    file.timer.unref();
    return undefined;
  }

  take(owner: object, target: MobileTarget, ids: readonly string[]): AttachmentLease | undefined {
    const files = this.owners.get(owner);
    const selected: StagedAttachment[] = [];
    for (const id of ids) {
      const file = files?.get(id);
      if (!file || file.held || file.written !== file.bytes.length || !sameTarget(file.target, target)) return undefined;
      selected.push(file);
    }
    for (const file of selected) {
      clearTimeout(file.timer);
      file.held = true;
    }
    return { files: selected, release: () => selected.forEach(file => this.discard(owner, file)) };
  }

  drop(owner: object): void {
    for (const file of this.owners.get(owner)?.values() ?? []) {
      if (!file.held) this.discard(owner, file);
    }
  }

  cancel(owner: object, target: MobileTarget, ids: readonly string[]): void {
    const files = this.owners.get(owner);
    for (const id of ids) {
      const file = files?.get(id);
      if (file && !file.held && sameTarget(file.target, target)) this.discard(owner, file);
    }
  }

  private discard(owner: object, file: StagedAttachment): void {
    const files = this.owners.get(owner);
    if (!files || files.get(file.id) !== file) return;
    clearTimeout(file.timer);
    files.delete(file.id);
    this.reserved -= file.bytes.length;
    if (!files.size) this.owners.delete(owner);
  }
}
