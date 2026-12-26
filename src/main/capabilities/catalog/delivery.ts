import { DELIVERY_GOALS } from '../../../shared/workerDelivery';

export const deliveryGoalProperty = { type: 'string', enum: [...DELIVERY_GOALS],
  description: 'Expected completion only. Shared: verify or human. Isolated: verify, integrate or human-integrate.' };
const text = { type: 'string', minLength: 1 };
export const deliveryRefProperty = { ...text, description: 'Current delivery.deliveryRef from observe. Required on versioned decisions and CLI handoffs.' };
export const deliveryRefsProperty = { type: 'object', additionalProperties: text, description: 'Versioned session IDs mapped to their observed deliveryRef.' };
export const deliveryDecisionProperties = {
  deliveryRef: deliveryRefProperty,
  previewRef: { ...text, description: 'Merge token from observe(includeGit=true) for this target.' },
  judgments: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false,
    required: ['id', 'evidence', 'reason'], properties: { id: text, evidence: text, reason: { ...text, maxLength: 400 } } },
    description: 'One judgment per manual criterion with its ID, an observed evidence ID and a short reason.' }
};
export const requirementsProperty = {
  type: 'object', additionalProperties: false, description: 'Optional trusted excerpts and delivery checks. See ~/.muster/skills/sessions/SKILL.md.',
  properties: {
    sources: { type: 'array', maxItems: 4, items: text },
    artifacts: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false,
      required: ['id', 'path'], properties: { id: text, path: text } } },
    criteria: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: false,
      required: ['id', 'description', 'kind'], properties: {
        id: text, description: { ...text, maxLength: 400 }, required: { type: 'boolean' }, source: text,
        kind: { type: 'string', enum: ['exists', 'contains', 'excludes', 'candidate', 'receipt', 'review'] },
        artifact: text, literal: { ...text, maxLength: 256 },
        receipt: { type: 'string', enum: ['turn.completed', 'handoff.stored', 'test.passed'] }
      } } }
  }
};
