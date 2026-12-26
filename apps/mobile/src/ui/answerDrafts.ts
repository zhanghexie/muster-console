import type { MobileQuestion, MobileQuestionAnswer } from '@muster/mobile-protocol';
import type { MobileDevice, MobileThreadRef } from '../model';

export type Answers = ReadonlyMap<string, MobileQuestionAnswer>;

export function questionIdentity(question: MobileQuestion) {
  return JSON.stringify([question.id, question.text, question.options, question.items, question.approval, question.localOnly]);
}

export function answerScope(ref: MobileThreadRef, version?: number) {
  return JSON.stringify([ref.hostId, version, ref.kind, ref.id]);
}

type Entry = { scope: string; key: string; answers: Answers; deadline?: number };

// Only the current navigation session owns these answers. Never write them into a chat draft.
export class AnswerDrafts {
  private entries = new Map<string, Entry>();

  read(scope: string, question: MobileQuestion) {
    const entry = this.entries.get(JSON.stringify([scope, question.id]));
    if (entry && entry.key === questionIdentity(question) &&
        (entry.deadline === undefined || entry.deadline > Date.now())) return entry.answers;
  }

  write(scope: string, question: MobileQuestion, answers: Answers) {
    const id = JSON.stringify([scope, question.id]);
    this.entries.delete(id);
    if (!answers.size || question.localOnly || (question.deadlineAt !== undefined && question.deadlineAt <= Date.now())) return;
    this.entries.set(id, { scope, key: questionIdentity(question), answers, deadline: question.deadlineAt });
    if (this.entries.size > 32) this.entries.delete(this.entries.keys().next().value!);
  }

  forget(scope: string, questionId: string) {
    this.entries.delete(JSON.stringify([scope, questionId]));
  }

  reconcile(scope: string, pending: MobileQuestion[]) {
    const keys = new Set(pending.map(questionIdentity));
    for (const [id, entry] of this.entries) {
      if (entry.scope === scope && !keys.has(entry.key)) this.entries.delete(id);
    }
  }

  prune(devices: MobileDevice[]) {
    for (const [id, entry] of this.entries) {
      const [hostId, version] = JSON.parse(entry.scope);
      if (!devices.some(device => device.id === hostId && (device.mediaVersion ?? null) === version && device.state !== 'revoked') ||
          (entry.deadline !== undefined && entry.deadline <= Date.now())) this.entries.delete(id);
    }
  }
}
