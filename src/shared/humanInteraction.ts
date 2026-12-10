import type { GuiApprovalView } from './guiWorker';
import type { ChatMessage, ChatUserQuestionView } from './types';

export const HUMAN_RESPONSE_MAX_MS = 15 * 60_000;
export const HUMAN_RESPONSE_TIMEOUT_MESSAGE =
  'The request timed out before the user responded. They may not have seen it. Decide whether to continue without an answer or end this turn and wait for the user.';

export type HumanInteraction =
  | { kind: 'approval'; card: GuiApprovalView }
  | { kind: 'question'; card: ChatUserQuestionView };

export interface HumanInteractionMessage {
  approval?: GuiApprovalView;
  userQuestion?: ChatUserQuestionView;
  interactionHistory?: HumanInteraction[];
}

export function messageInteractions(message: HumanInteractionMessage): HumanInteraction[] {
  const interactions = [...(message.interactionHistory ?? [])];
  if (message.approval) interactions.push({ kind: 'approval', card: message.approval });
  if (message.userQuestion) interactions.push({ kind: 'question', card: message.userQuestion });
  return interactions;
}

export function isApprovalPending(approval: GuiApprovalView): boolean {
  return approval.status === undefined || approval.status === 'pending';
}

export function rememberInteraction(message: HumanInteractionMessage, interaction: HumanInteraction): void {
  message.interactionHistory = [...(message.interactionHistory ?? []), interaction];
}

function isSettledApprovalQuestion(card: ChatUserQuestionView): boolean {
  return card.approval === true && card.status !== 'pending';
}

export function hideSettledSchedulerApprovals<T extends ChatMessage>(message: T): T {
  const { userQuestion, interactionHistory } = message;
  const visibleQuestion = userQuestion && isSettledApprovalQuestion(userQuestion) ? undefined : userQuestion;
  const visibleHistory = interactionHistory?.filter(item => item.kind === 'approval'
    ? isApprovalPending(item.card) : !isSettledApprovalQuestion(item.card));
  if (visibleQuestion === userQuestion && visibleHistory?.length === interactionHistory?.length) return message;
  return { ...message, userQuestion: visibleQuestion, interactionHistory: visibleHistory?.length ? visibleHistory : undefined };
}

/** Local-only questions can advertise a pending request remotely without exposing its details. */
export function remoteSchedulerMessage<T extends ChatMessage>(source: T): T {
  const message = hideSettledSchedulerApprovals(source);
  const strip = (card: ChatUserQuestionView): ChatUserQuestionView =>
    card.localOnly ? { ...card, questions: card.questions.map(({ detail: _detail, ...item }) => item) } : card;
  const question = message.userQuestion;
  const history = message.interactionHistory;
  if (!question?.localOnly && !history?.some(item => item.kind === 'question' && item.card.localOnly)) return message;
  return {
    ...message,
    ...(question ? { userQuestion: strip(question) } : {}),
    ...(history ? { interactionHistory: history.map(item => item.kind === 'question' ? { ...item, card: strip(item.card) } : item) } : {})
  };
}

export function formatHumanCountdown(remainingSeconds: number): string {
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
