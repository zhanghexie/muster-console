import type { ConnectionDiagnostics } from './connection';
import type { MobileConversation, MobileHost, MobileQuestionReply, MobileTarget, MobileThread, MobileTurnState } from '@muster/mobile-protocol';

export type MobileThreadRef = MobileTarget & { hostId: string };
export const MOBILE_DRAFT_TEXT_LIMIT = 12_000;

/** A send crossed the connection but the host did not confirm its outcome. */
export class UnconfirmedActionError extends Error {}

export interface MobileDraftAttachment {
  id: string;
  uri: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface MobileDevice extends MobileHost {
  diagnostics?: ConnectionDiagnostics;
  mediaVersion?: number;
  /** Pairing-scoped, non-secret namespace for routing local notification taps. */
  notificationKey?: string;
  syncedAt?: number;
  state: 'connecting' | 'online' | 'offline' | 'revoked';
  error?: string;
  agents: MobileConversation[];
  conversations: MobileConversation[];
}

export interface MobileOpenThread {
  ref: MobileThreadRef;
  hostName: string;
  data?: MobileThread;
  /** Current foreground connection observation, independent of cached history. */
  turnState?: MobileTurnState;
  queuedCount?: number;
  /** Last activity seen before the current unread run, retained for this visit. */
  unreadAfter?: number;
  /** Do not count activity that arrived after this visit started. */
  unreadThrough?: number;
  delivery?: 'sent' | 'queued';
  loading: boolean;
  error?: string;
  draftSaveError?: string;
  draftDenied?: boolean;
  attachmentDraftReady?: boolean;
  attachmentDraftError?: string;
}

export interface MobileModel {
  ready: boolean;
  refreshing: boolean;
  error?: string;
  devices: readonly MobileDevice[];
  recent: readonly MobileThreadRef[];
  pinnedRecent?: readonly MobileThreadRef[];
  unreadRecent?: readonly MobileThreadRef[];
  thread?: MobileOpenThread;
  /** With a target, verify the active transcript with that computer before allowing a retry. */
  refresh(ref?: MobileThreadRef): Promise<void>;
  pair(invite: string): Promise<void>;
  removeHost(id: string): Promise<void>;
  retryHost(id: string): Promise<void>;
  openThread(ref: MobileThreadRef, options?: { fromBoard: true }): Promise<void>;
  acceptShare?(ref: MobileThreadRef, share: import('./systemHandoff').IncomingShare): Promise<void>;
  removeRecent(ref: MobileThreadRef): Promise<void | (() => Promise<void>)>;
  setRecentPinned?(ref: MobileThreadRef, pinned: boolean): Promise<void>;
  setRecentUnread?(ref: MobileThreadRef, unread: boolean): Promise<void>;
  draftStatus?(ref: MobileThreadRef): { text: boolean; attachments: boolean };
  closeThread(): void;
  loadOlder(ref: MobileThreadRef): Promise<void>;
  loadImage?(ref: MobileThreadRef, messageId: string, imageId: string): Promise<string>;
  loadWorkspaceAvatar?(hostId: string, workspaceId: string, imageId: string): Promise<string>;
  send(ref: MobileThreadRef, text: string, attachments?: readonly MobileDraftAttachment[]): Promise<void>;
  draftText(ref: MobileThreadRef): string | undefined;
  rememberDraftText(ref: MobileThreadRef, text: string): void;
  setModel?(ref: MobileThreadRef, modelId: string): Promise<void>;
  draftAttachments?(ref: MobileThreadRef): readonly MobileDraftAttachment[];
  rememberDraftAttachments?(ref: MobileThreadRef, attachments: readonly MobileDraftAttachment[]): Promise<void>;
  approve(ref: MobileThreadRef, approvalId: string, approved: boolean): Promise<void>;
  answer(ref: MobileThreadRef, questionId: string, answer: MobileQuestionReply): Promise<void>;
}
