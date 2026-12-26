/** sessions 组的验收与跨会话协作能力 */
import type { ToolDef } from './types';
import { sessionIdProp } from './types';
import { ESCALATE_BUDGET_LIMIT } from '../../../shared/escalateBudget';
import { SESSION_PHASE_GUIDANCE, SESSION_PHASE_LABELS } from '../../../shared/workerGuidance';
import { MODEL_STATUS_PHASES } from '../../../shared/setStatus';
import { deliveryGoalProperty, deliveryDecisionProperties, deliveryRefProperty, requirementsProperty } from './delivery';

export const SESSIONS_OPS_TOOL_DEFS: ToolDef[] = [
  {
    name: 'sessions.review',
    summary: "Accept, send back, defer or process",
    description:
      "Review the observed deliveryRef. A red dimension gate blocks passed. Recorded overrides require a justified false positive.",
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        ...sessionIdProp,
        ...deliveryDecisionProperties,
        evidenceId: { type: 'string', description: 'Only linkEvidence. Exact unbound reply or handoff ID, with a reason in note.' },
        decision: {
          type: 'string',
          enum: ['passed', 'rejected', 'deferred', 'processed', 'verifying', 'verified', 'linkEvidence'],
          description: "verifying starts this turn’s check. verified records only. passed accepts/merges. rejected sends rework. processed archives without acceptance. linkEvidence requires evidenceId and note."
        },
        note: { type: 'string', description: "Send-back body or review note." },
        skipDimensionGate: {
          type: 'boolean',
          description:
            "For passed only: override a red gate ONLY for a verified false positive; recorded in history."
        }
      },
      required: ['sessionId', 'decision']
    }
  },
  {
    name: 'sessions.setStatus',
    summary: "Report phase or update status capsule",
    description:
      `${SESSION_PHASE_GUIDANCE} Supply phase or note. Omit sessionId for your own session. Budget: ${ESCALATE_BUDGET_LIMIT} attention notifications per session. If refused, don't retry.`,
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        sessionId: {
          type: 'string',
          description:
            "Host UUID, >=8-char prefix or worktree path; bound Workers may omit. Scheduler omission targets itself."
        },
        externalSessionId: {
          type: 'string',
          description: "Runtime session id fallback when sessionId is absent."
        },
        phase: {
          type: 'string',
          description: SESSION_PHASE_LABELS,
          enum: MODEL_STATUS_PHASES
        },
        note: {
          type: 'string',
          maxLength: 10,
          description:
            "Any text up to 10 characters; no preset vocabulary. Does not change phase; defaults by phase. Longer text is rejected."
        },
        reason: {
          type: 'string',
          description:
            "Required for needs_you within 60s of turn start; for a blocker give one focused question (attempts/blocker/evidence)."
        },
        kind: {
          type: 'string',
          description:
            "Capsule color only; defaults from phase.",
          enum: ['info', 'active', 'waiting', 'done', 'error']
        }
      }
    }
  },
  {
    name: 'sessions.setModel',
    summary: "Set or clear a session model override",
    description:
      "Set or clear a GUI session model override. Support and model availability depend on the selected engine. Idle connections are replaced; busy sessions use the new setting on the next turn. ACP applies a selected model only after the agent confirms it.",
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        ...sessionIdProp,
        providerId: { type: 'string', description: "Provider id; both IDs empty resets to global." },
        modelId: { type: 'string' }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'sessions.setThinking',
    summary: "Set or reset Pi thinking level",
    description:
      "Set Pi thinking now/next turn; omit level to reset. Cursor rejects: use model parameters instead.",
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        ...sessionIdProp,
        level: {
          type: 'string',
          enum: ['off', 'low', 'medium', 'high', 'max'],
          description: "Omit to reset the session override."
        }
      },
      required: ['sessionId']
    }
  },
  {
    name: 'sessions.requestIntegrate',
    schedulerHidden: true,
    description:
      'Ask the scheduler to evaluate and merge the committed isolated task tree once the delivery meets the task acceptance conditions.',
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        ...sessionIdProp,
        deliveryRef: deliveryRefProperty,
        note: { type: 'string', description: 'Optional short note, goes into the scheduler coordination message' }
      }
    }
  },
  {
    name: 'sessions.message',
    summary: "Send mail or interrupt an authorized session",
    description: "Send mail across harnesses. stored means persisted, not read/handled. Normal mail wakes idle recipients; busy recipients are retried while unread. Archived/deleted recipients are not woken. Query sent for the read receipt or current wake status. Final replies are not forwarded: send delivery mail when needed.",
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: "Host session id; scheduler=current workspace scheduler, parent=host-bound parent." },
        deliveryRef: deliveryRefProperty,
        deliveryGoal: deliveryGoalProperty,
        newDelivery: { type: 'boolean', description: 'Scheduler starts new work. For a legacy Worker use legacyDelivery.newDeliveryRef as deliveryRef.' },
        requirements: requirementsProperty,
        amendment: { type: 'object', additionalProperties: false, required: ['requirementsRef', 'requirements'],
          description: 'Same round. Use a fresh user source.',
          properties: { requirementsRef: { type: 'string' }, requirements: requirementsProperty, recheckEvidenceId: { type: 'string' } } },
        interrupt: { type: 'boolean', description: "Default false. Scheduler may interrupt managed sessions, others only direct children. Store first, prefer native steering, else stop then wake. Check receipt for interject/queued/stopped." },
        text: { type: 'string', description: "Full body, max 262144 chars; excess rejected, not truncated." },
        subject: { type: 'string' },
        idempotencyKey: { type: 'string', description: "Reuse for retries of the same mail; changed content with the same key is rejected." },
        kind: { type: 'string', enum: ['ask', 'answer', 'notice', 'handoff'], description: "Default notice." },
        replyTo: { type: 'string', description: "messageId/askId being answered, from the mailbox query." }
      },
      required: ['to', 'text']
    }
  },
  {
    name: 'waitFor',
    summary: 'Arm a one-shot continuation without stopping the current turn',
    description: "Arm a one-shot mail, event, session or time wait and keep working. A matching session state is ready immediately. Normal delivers at idle; preempt can interrupt only the turn that armed it, if supported. A later turn always keeps its boundary. The continuation includes firedBy, observedAt, fireInstanceId and your note verbatim. Ignore an already handled fireInstanceId. See ~/.muster/skills/sessions/SKILL.md.",
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        condition: { type: 'object', description: 'mail: {kind,from?,replyTo?}; event: {kind,source,types?,scope?}; session: {kind,sessionId,phase}; time: {kind,at} (ISO local or zoned date-time).',
          properties: { kind: { type: 'string', enum: ['mail', 'event', 'session', 'time'] }, from: { type: 'string' }, replyTo: { type: 'string' },
            source: { type: 'string' }, types: { type: 'array', items: { type: 'string' } }, scope: { type: 'string' }, sessionId: { type: 'string' },
            phase: { type: 'string', enum: ['needs_you', 'idle'] }, at: { type: 'string' } }, required: ['kind'] },
        note: { type: 'string', maxLength: 2000 },
        priority: { type: 'string', enum: ['normal', 'preempt'] },
        deadlineMs: { type: 'integer', minimum: 0, description: 'Relative timeout in milliseconds.' }
      }, required: ['condition', 'note']
    }
  },
  {
    name: 'sessions.readMessages',
    summary: "Read mail and continue pages",
    description: "Read mail in batches. Follow nextCursor only if hasMore=true. Stop at hasMore=false or reason=empty. Save nextCursor as a checkpoint for later arrivals. Use host.waitFor to wait for new mail. wakeDeferred gives the reason and retryWhileUnread, wakeError is a delivery exception, and read/readAt record opened mail.",
    dangerous: false,
    parameters: {
      type: 'object',
      properties: {
        box: { type: 'string', enum: ['inbox', 'sent'] },
        messageId: { type: 'string', description: "Read this mail; omit for batch." },
        mailboxWorkspaceId: { type: 'string', description: "Storage workspace from results; needed for colliding legacy message IDs." },
        limit: { type: 'number', description: "1-50, default 12. Batch: nextCursor; summary lists: nextOffset." },
        unreadOnly: { type: 'boolean', description: "Unread-only initial fetch; cursor follows position regardless of read state." },
        since: { type: 'number', description: "Only mail after this Unix millisecond timestamp." },
        listOffset: { type: 'integer', minimum: 0, description: "Summary offset; requires includeBody=false or default sent. No messageId/cursor. Default 0; batch uses nextCursor." },
        bodyOffset: { type: 'integer', minimum: 0, description: "Body character offset; requires messageId, no cursor. Default 0; continue with nextOffset." },
        length: { type: 'number', description: "Single-body page: 1-5000 chars, default 4000. Batch: at most 5000 per mail." },
        includeBody: { type: 'boolean', description: "Inbox default true. False previews without marking read; unreturned pages stay unread." },
        maxChars: { type: 'number', description: "Batch JSON budget: default 8000, max 10000; insufficient budget errors without marking read." },
        cursor: { type: 'string', description: "The cursor is bound to the mailbox, box and workspace. Use start to read from the beginning. Resume with a saved nextCursor, or reuse cursor to replay." }
      }
    }
  },
  {
    name: 'sessions.integrate',
    description:
      "Merge a verified, committed isolated task tree into its target branch. Only its workspace scheduler can call this. Dirty task trees and overlapping target changes block. Post-merge npm/typecheck gates apply. Multi-repo preflight conflicts block all repositories; execution failures may leave partial results.",
    dangerous: true,
    parameters: {
      type: 'object',
      properties: {
        ...sessionIdProp,
        ...deliveryDecisionProperties,
        target: {
          type: 'string',
          description: "Default: each repo's recorded base (legacy: origin/HEAD or main/master). Explicit branch applies to all repos; missing in any rejects all."
        },
        message: {
          type: 'string',
          description: "Merge commit message; default Git text (host text with noFf)."
        },
        noFf: {
          type: 'boolean',
          description: "Use --no-ff; default false permits fast-forward."
        },
        stashMain: {
          type: 'boolean',
          description:
            "Default false: stash overlapping main-repo files, then pop after merge. Not forwarded by sessions.review."
        },
        skipNpmInstall: {
          type: 'boolean',
          description: "Skip post-merge npm install."
        },
        skipTypecheck: {
          type: 'boolean',
          description: "Skip post-merge typecheck."
        },
        onGateFail: {
          type: 'string',
          enum: ['warn', 'abort'],
          description: "Verification failure: warn (default) keeps merge; abort rolls it back."
        },
        note: { type: 'string', description: "Optional acceptance note to record with the merge." }
      }
    }
  },
];
