import type { ToolDef } from './types';
import { CURSOR_ASK_QUESTION_SCHEMA } from '../../../shared/cursorAskQuestion';

const string = { type: 'string', minLength: 1 };
const questionProperties = CURSOR_ASK_QUESTION_SCHEMA.properties as Record<string, unknown>;

/** Staged definitions only. Register atomically with the global host.* migration. */
export const HOST_ASK_DEF: ToolDef = {
  name: 'host.ask', dangerous: false,
  description: 'Ask for a confirmation, text or structured choice. The user responds in the session composer. A missed request returns a timeout error within 15 minutes. confirm/text require title; choice requires questions.',
  parameters: {
    type: 'object',
    properties: { kind: { type: 'string', enum: ['confirm', 'text', 'choice'] }, title: { type: 'string' },
      detail: { type: 'string' }, message: { type: 'string' }, defaultValue: { type: 'string' },
      placeholder: { type: 'string' }, multiline: { type: 'boolean' }, questions: questionProperties.questions },
    required: ['kind'],
    // Per-kind required/forbidden fields are enforced by routeHostAsk so the
    // model-facing root stays a plain object (strict providers reject root unions).
    additionalProperties: false
  }
};

export const HOST_SESSION_UPDATE_DEF: ToolDef = {
  name: 'host.sessions.update', dangerous: false,
  description: 'Update one or more session fields. Workers may rename themselves or archive direct children; other fields require scheduler identity. Partial failures report completed effects.',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      sessionId: { type: 'string', minLength: 1 }, name: string,
      pinned: { type: 'boolean' }, archived: { type: 'boolean' }, orchestrated: { type: 'boolean' },
      model: { anyOf: [{ type: 'object', additionalProperties: false,
        properties: { providerId: string, modelId: string }, required: ['providerId', 'modelId'] }, { type: 'null' }] },
      thinking: { enum: ['off', 'low', 'medium', 'high', 'max', null] }
    },
    anyOf: ['name', 'pinned', 'archived', 'orchestrated', 'model', 'thinking'].map(field => ({ type: 'object', required: [field] }))
  } as ToolDef['parameters']
};
