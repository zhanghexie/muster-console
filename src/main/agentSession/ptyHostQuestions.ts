import { createHash, randomUUID } from 'node:crypto';
import type { ChatUserQuestionView } from '../../shared/types';
import type { AppContext } from '../context';
import type { GuiUserQuestionOutcome, GuiUserQuestionRequest } from './types';
import { humanResponseDeadline, scheduleHumanResponseDeadline } from './humanResponseDeadline';

export interface PtyHostQuestionRecord {
  createdAt: number;
  userQuestion: ChatUserQuestionView;
}

const HISTORY_LIMIT = 32;
const logId = (id: string) => `pty-questions-${createHash('sha256').update(id).digest('hex')}`;

/** The PTY stream belongs to the engine. Store host question records alongside it. */
export class PtyHostQuestions {
  private readonly records = new Map<string, PtyHostQuestionRecord[]>();
  private readonly requests = new Map<string, {
    sessionId: string;
    isCurrent(): boolean;
    finish(outcome: GuiUserQuestionOutcome): void;
  }>();

  constructor(private readonly ctx: AppContext) {}

  list(sessionId: string): PtyHostQuestionRecord[] {
    const memo = this.records.get(sessionId);
    if (memo) return memo;
    const log = this.ctx.sessionLogs?.openSync('plugin', logId(sessionId));
    const records: PtyHostQuestionRecord[] = [];
    if (log) {
      for (let fromSeq = 1;;) {
        const events = log.readRangeSync({ fromSeq, limit: 128 });
        if (!events.length) break;
        for (const event of events) {
          if (event.type !== 'pty.question.settled') continue;
          records.push(event.payload as PtyHostQuestionRecord);
          if (records.length > HISTORY_LIMIT) records.shift();
        }
        fromSeq = events.at(-1)!.seq + 1;
      }
    }
    records.sort((a, b) => a.createdAt - b.createdAt);
    this.records.set(sessionId, records);
    return records;
  }

  request(sessionId: string, req: GuiUserQuestionRequest, signal: AbortSignal, isCurrent: () => boolean): Promise<GuiUserQuestionOutcome> {
    if (!isCurrent() || signal.aborted) return Promise.resolve({ kind: 'aborted' });
    const questionId = randomUUID();
    const createdAt = Date.now();
    const deadlineAt = humanResponseDeadline(req.timeoutMs, createdAt);
    const userQuestion: ChatUserQuestionView = { questionId, status: 'pending', deadlineAt, questions: req.questions,
      ...(req.approval ? { approval: true } : {}), ...(req.localOnly ? { localOnly: true } : {}) };
    const record = { createdAt, userQuestion };
    const history = [...this.list(sessionId), record];
    return new Promise(resolve => {
      const finish = (requested: GuiUserQuestionOutcome) => {
        if (!this.requests.delete(questionId)) return;
        stopTimer();
        signal.removeEventListener('abort', cancel);
        const outcome = Date.now() >= deadlineAt ? { kind: 'timedOut' as const } : requested;
        const settled: PtyHostQuestionRecord = { createdAt, userQuestion: { ...userQuestion,
          status: outcome.kind, ...(outcome.kind === 'answered' ? { answers: outcome.answers } : {}) } };
        const latest = this.list(sessionId).map(item => item.userQuestion.questionId === questionId ? settled : item);
        this.records.set(sessionId, [...latest.filter(item => item.userQuestion.status !== 'pending').slice(-HISTORY_LIMIT),
          ...latest.filter(item => item.userQuestion.status === 'pending')].sort((a, b) => a.createdAt - b.createdAt));
        try {
          const id = logId(sessionId);
          this.ctx.sessionLogs?.openSync('plugin', id).appendSync({ eventId: questionId, sessionId: id, seq: 0,
            type: 'pty.question.settled', schemaVersion: 1, createdAt, payload: settled });
        } catch (error) {
          console.error('[PTY question] history write failed', error);
        }
        resolve(outcome);
        this.publish(sessionId);
      };
      const cancel = () => finish({ kind: 'aborted' });
      const stopTimer = scheduleHumanResponseDeadline(deadlineAt, () => finish({ kind: 'timedOut' }));
      this.requests.set(questionId, { sessionId, finish, isCurrent });
      signal.addEventListener('abort', cancel, { once: true });
      this.records.set(sessionId, history);
      this.publish(sessionId);
    });
  }

  respond(sessionId: string, questionId: string, action: 'answer' | 'abort', answers: NonNullable<ChatUserQuestionView['answers']> = [], local = false): boolean {
    const request = this.requests.get(questionId);
    if (!request || request.sessionId !== sessionId || !request.isCurrent()) return false;
    const card = this.list(sessionId).find(item => item.userQuestion.questionId === questionId)?.userQuestion;
    if (!card || card.status !== 'pending' || card.localOnly && !local) return false;
    if (Date.now() >= card.deadlineAt!) {
      request.finish({ kind: 'timedOut' });
      return false;
    }
    if (action === 'answer' && (!Array.isArray(answers) || answers.length !== card.questions.length || answers.some(answer =>
      !answer || typeof answer.id !== 'string' || !Array.isArray(answer.selected) || answer.selected.some(value => typeof value !== 'string') ||
      (answer.custom !== undefined && typeof answer.custom !== 'string')))) return false;
    request.finish(action === 'answer' ? { kind: 'answered', answers } : { kind: 'aborted' });
    return true;
  }

  async remove(sessionId: string): Promise<void> {
    for (const request of this.requests.values()) {
      if (request.sessionId === sessionId) request.finish({ kind: 'aborted' });
    }
    this.records.delete(sessionId);
    const id = logId(sessionId);
    const logs = this.ctx.sessionLogs;
    if (!logs) return;
    await logs.release(id, 'plugin');
    try { logs.openSync('plugin', id).deleteSync(); }
    finally { await logs.release(id, 'plugin'); }
  }

  boardRequests(sessionId: string): import('../../shared/boardNext').BoardRequest[] | undefined {
    // Only inspect in-memory requests. Reading the full history here would make a snapshot open every PTY log.
    return this.records.get(sessionId)?.flatMap(({ createdAt, userQuestion: q }) =>
      q.status === 'pending' && this.requests.has(q.questionId)
        ? [{ id: q.questionId, kind: q.approval ? 'approval' : 'question',
            ...(q.localOnly ? { desktopOnly: true as const } : { prompt: q.questions[0]?.question?.trim().slice(0, 180) }),
            since: createdAt, deadlineAt: q.deadlineAt }] : []);
  }

  private publish(sessionId: string): void {
    this.ctx.sessions?.broadcast?.();
    this.ctx.getWindow()?.webContents.send('pty:hostQuestions', { sessionId, records: this.list(sessionId) });
  }
}
