import type { ReadMailPresentation } from './mailReadPresentation';
import type { MailActivity } from './mailActivity';
import type { UiArtifactLinkMatch } from './uiArtifactLink';

/** Host-owned presentation data. It is never a model message or tool result. */
export type DisplayItemPayload = { kind: 'mail'; pages: ReadMailPresentation[] } | { kind: 'sent-mail'; letter: MailActivity };
export type DisplayItem = (DisplayItemPayload | { kind: 'widget'; match: UiArtifactLinkMatch }) & { id: string; anchorPartIndex: number };
export type DisplayItemSink = (payload: DisplayItemPayload) => boolean;
