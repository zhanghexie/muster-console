export * from './board';
export const MOBILE_PROTOCOL_VERSION = 1;
export const MOBILE_CONNECT_PATH = '/mobile/v1/connect';
export const MOBILE_PAIR_SCHEME = 'muster-mobile:';
export const MOBILE_PAIRING_CODE_MAX_BYTES = 190;
export const MOBILE_PAIRING_LIFETIME_MS = 120_000;
export const MOBILE_DEFAULT_PUBLIC_STUN = 'stun:stun.cloudflare.com:3478';
// Stable route aliases keep multi-region QR codes within the v2 size budget.
export const MOBILE_GLOBAL_ORIGIN = 'https://muster-mobile-signaling.1479406235.workers.dev';
export const MOBILE_CN_ORIGIN = 'https://signal.musterconsole.cn';
export const MOBILE_CN_STUN = 'stun:turn.musterconsole.cn:3478';
export const MOBILE_CHANNEL_LABEL = 'muster-mobile-v1';
export const MOBILE_WORKSPACE_AVATAR_PREFIX = 'muster-mobile-avatar:';
export const MOBILE_ATTACHMENT_CHUNK_BYTES = 192 * 1024;
export const MOBILE_ATTACHMENT_MAX_FILES = 8;
export const MOBILE_ATTACHMENT_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const MOBILE_ATTACHMENT_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
export const MOBILE_IMAGE_CHUNK_BYTES = MOBILE_ATTACHMENT_CHUNK_BYTES;
export const MOBILE_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

export interface MobileAttachmentLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
}

export const MOBILE_ATTACHMENT_LIMITS: Readonly<MobileAttachmentLimits> = Object.freeze({
  maxFiles: MOBILE_ATTACHMENT_MAX_FILES,
  maxFileBytes: MOBILE_ATTACHMENT_MAX_FILE_BYTES,
  maxTotalBytes: MOBILE_ATTACHMENT_MAX_TOTAL_BYTES
});

export type MobilePlatform = 'darwin' | 'win32' | 'linux';
export type MobilePhase = 'working' | 'needs_you' | 'done' | 'error' | 'idle';

export interface MobileHost {
  id: string;
  name: string;
  platform: MobilePlatform;
}

export interface MobileTarget {
  kind: 'agent' | 'worker';
  id: string;
}

export interface MobileConversation {
  target: MobileTarget;
  workspaceId: string;
  workspaceName: string;
  title: string;
  phase: MobilePhase;
  /** Optional on hosts predating the next-action board. No tool data, names or action tokens. */
  board?: import('./board').BoardSummary;
  /** Workspace aggregate is carried only by its scheduler. */
  boardQueue?: import('./board').BoardQueue;
  updatedAt: number;
  preview?: string;
  /** The host has observed a user-facing exchange, even if there is no text preview. */
  hasMessages?: boolean;
  /** A built-in workspace icon token, an uploaded avatar reference, or an older emoji. */
  icon?: string;
  archived?: boolean;
  /** Keep this conversation accessible on the board while omitting it from Recents. */
  excludeFromRecents?: true;
}

export interface MobileSnapshot {
  type: 'snapshot';
  agents: MobileConversation[];
  conversations: MobileConversation[];
}

export const MOBILE_SNAPSHOT_PAGE_BYTES = 256 * 1024;
export const MOBILE_SNAPSHOT_MAX_BYTES = 16 * 1024 * 1024;
export const MOBILE_SNAPSHOT_MAX_PAGES = 96;

export type MobileSnapshotPage = {
  type: 'snapshotPage';
  revision: string;
} & (
  | { agents: MobileConversation[]; conversations: MobileConversation[]; cursor?: string; unchanged?: never }
  | { unchanged: true; agents?: never; conversations?: never; cursor?: never }
);

export interface MobileApproval {
  id: string;
  title: string;
  detail?: string;
  state?: 'pending' | 'approved' | 'denied' | 'resolved' | 'aborted' | 'timedOut';
  deadlineAt?: number;
  decision?: string;
  canApprove?: boolean;
  canDeny?: boolean;
}

export interface MobileQuestionOption {
  label: string;
  value: string;
  description?: string;
}

export interface MobileQuestionItem {
  id: string;
  text: string;
  detail?: string;
  header?: string;
  options?: MobileQuestionOption[];
  multiSelect?: boolean;
  intent?: { kind: string; approve?: string };
  textInput?: { defaultValue?: string; placeholder?: string; multiline?: boolean; allowEmpty?: boolean };
}

export interface MobileQuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

export type MobileQuestionReply = string | MobileQuestionAnswer[] | { abort: true };

export interface MobileQuestion {
  id: string;
  text: string;
  options?: MobileQuestionOption[];
  items?: MobileQuestionItem[];
  status?: 'pending' | 'answered' | 'aborted' | 'timedOut';
  deadlineAt?: number;
  approval?: true;
  localOnly?: true;
  answered?: boolean;
  answers?: MobileQuestionAnswer[];
  abortReason?: 'superseded';
  canAbort?: boolean;
}

export interface MobileImageRef {
  id: string;
  name?: string;
  mimeType?: string;
  /** Opaque destination replacing a Markdown image URL in the mobile projection. */
  source?: string;
}

export type MobileMessagePart =
  | { kind: 'text' | 'thinking'; text: string }
  | { kind: 'tool'; id: string; name: string; status: 'running' | 'ok' | 'error' | 'cancelled'; input?: string; output?: string; patch?: string; durationMs?: number }
  | { kind: 'question'; question: MobileQuestion }
  | { kind: 'approval'; approval: MobileApproval }
  | { kind: 'plan'; status: 'pending' | 'executing' | 'done' | 'abandoned'; markdown?: string; steps: { step: number; text: string; completed: boolean }[] }
  | { kind: 'changes'; state: 'collecting' | 'ready' | 'error'; files: { path: string; kind: 'added' | 'modified' | 'deleted'; added: number | null; removed: number | null }[] }
  | { kind: 'notice'; tone: 'info' | 'error'; text: string; outcome?: 'stopped' };

export interface MobileMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: number;
  approval?: MobileApproval;
  question?: MobileQuestion;
  attachments?: string[];
  parts?: MobileMessagePart[];
  images?: MobileImageRef[];
}

export interface MobileModelOption {
  id: string;
  label: string;
  provider?: string;
  acceptsImages?: boolean;
}

export interface MobileComposer {
  models: MobileModelOption[];
  modelId?: string;
  attachments?: MobileAttachmentLimits;
}

export type MobileTurnState = 'idle' | 'processing' | 'waiting' | 'background';

export interface MobileThread extends MobileConversation {
  type: 'thread';
  messages: MobileMessage[];
  canSend: boolean;
  olderThan?: number;
  composer?: MobileComposer;
  /** Digest of the projected latest page. Older history pages omit it. */
  revision?: string;
  /** Live scheduler or GUI Worker turn, present only on the latest page from supporting hosts. */
  turnState?: MobileTurnState;
  /** Conversation messages in the desktop scheduler queue, on its latest page only. */
  queuedCount?: number;
}

export interface MobileThreadUnchanged {
  type: 'threadUnchanged';
  revision: string;
}

export interface MobileUploadAction {
  type: 'upload';
  target: MobileTarget;
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
  offset: number;
  data: string;
}

export type MobileAction =
  | { type: 'snapshot' }
  | ({ type: 'snapshotPage' } & ({ revision?: string; cursor?: never } | { cursor: string; revision?: never }))
  | ({ type: 'thread'; target: MobileTarget } & ({ revision?: string; before?: never } | { before: number; revision?: never }))
  | { type: 'image'; target: MobileTarget; messageId: string; imageId: string; offset?: number; revision?: string }
  | { type: 'workspaceAvatar'; target: { kind: 'agent'; id: string }; imageId: string; offset?: number; revision?: string }
  | { type: 'send'; target: MobileTarget; text: string; attachmentIds?: string[] }
  | { type: 'setModel'; target: MobileTarget; modelId: string }
  | { type: 'discardUploads'; target: MobileTarget; attachmentIds: string[] }
  | MobileUploadAction
  | { type: 'approve'; target: MobileTarget; approvalId: string; approved: boolean }
  | ({ type: 'answer'; target: MobileTarget; questionId: string } &
      ({ answer: string; answers?: never; abort?: never } | { answers: MobileQuestionAnswer[]; answer?: never; abort?: never } |
        { abort: true; answer?: never; answers?: never }));

export type MobileRequest = MobileAction & { id: string };

export interface MobileReceipt {
  type: 'receipt';
  queued?: boolean;
}

export interface MobileImageChunk {
  type: 'image';
  id: string;
  mimeType: string;
  data: string;
  offset: number;
  size: number;
  revision?: string;
}

export type MobilePayload = MobileSnapshot | MobileSnapshotPage | MobileThread | MobileThreadUnchanged | MobileReceipt | MobileImageChunk;

export interface MobileError {
  code: 'bad_request' | 'not_found' | 'denied' | 'busy' | 'failed';
  message: string;
}

export type MobileResponseResult =
  | { ok: true; data: MobilePayload }
  | { ok: false; error: MobileError };

export type MobileResponse = MobileResponseResult & { id: string };

export interface MobileConnectOffer {
  v: typeof MOBILE_PROTOCOL_VERSION;
  hostId: string;
  credentialId: string;
  deviceName: string;
  nonce: string;
  sdp: string;
  proof: string;
}

export interface MobileConnectAnswer {
  v: typeof MOBILE_PROTOCOL_VERSION;
  host: MobileHost;
  sdp: string;
  proof: string;
}

export const MOBILE_REVOCATION_CHALLENGE_BYTES = 16;

export function revocationKeyInput(hostId: string, credentialId: string): string {
  return JSON.stringify(['muster-mobile-revocation-key-v1', hostId, credentialId]);
}

export function revocationChallengeInput(
  offer: Pick<MobileConnectOffer, 'v' | 'hostId' | 'credentialId' | 'deviceName' | 'sdp'>, challenge: string
): string {
  return JSON.stringify(['muster-mobile-revocation-challenge-v1', offer.v, offer.hostId, offer.credentialId, offer.deviceName, challenge, offer.sdp]);
}

export function revocationAnswerProofInput(offer: MobileConnectOffer, answer: Omit<MobileConnectAnswer, 'proof'>): string {
  return JSON.stringify(['muster-mobile-revocation-answer-v1', answerProofInput(offer, answer)]);
}

/** One rejected application description, without any ICE or DTLS candidate. RFC 8841 §10.3. */
export function revokedMobileSdp(offerSdp: string): string | undefined {
  const media = offerSdp.match(/^m=[^\r\n]+/gm);
  if (media?.length !== 1) return undefined;
  const application = /^m=application[ \t]+\d{1,5}[ \t]+((?:UDP\/)?DTLS\/SCTP)[ \t]+(webrtc-datachannel|\d{1,5})[ \t]*$/i.exec(media[0]!);
  if (!application) return undefined;
  const mid = /^a=mid:([a-zA-Z0-9_\-.]{1,64})\r?$/m.exec(offerSdp)?.[1];
  return [
    'v=0', 'o=- 0 0 IN IP4 0.0.0.0', 's=-', 'c=IN IP4 0.0.0.0', 't=0 0',
    `m=application 0 ${application[1]} ${application[2]}`, ...(mid ? ['a=mid:' + mid] : []), ''
  ].join('\r\n');
}

export function offerProofInput(offer: Omit<MobileConnectOffer, 'proof'>): string {
  return JSON.stringify(['muster-mobile-offer', offer.v, offer.hostId, offer.credentialId, offer.deviceName, offer.nonce, offer.sdp]);
}

export function answerProofInput(offer: MobileConnectOffer, answer: Omit<MobileConnectAnswer, 'proof'>): string {
  return JSON.stringify([
    'muster-mobile-answer',
    answer.v,
    offer.credentialId,
    offer.nonce,
    offer.proof,
    answer.host.id,
    answer.host.name,
    answer.host.platform,
    answer.sdp
  ]);
}
