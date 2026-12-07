import type { ToolDef } from './types';
import { buildRunToolDomain, SKILL_ROOT } from './runFactory';
import { EXPERT_NAME_LIMIT, EXPERT_SPECIALTY_LIMIT } from '../../../shared/expertFriends';

const expertId = { type: 'string', minLength: 1, description: 'Exact expert ID from list.' };
const name = { type: 'string', minLength: 1, maxLength: EXPERT_NAME_LIMIT };
const specialty = { type: 'string', minLength: 1, maxLength: EXPERT_SPECIALTY_LIMIT };
const functions = { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 120 } };
const references = { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 250 }, description: 'Relevant skill and documentation paths.' };
const workerId = { type: 'string', minLength: 1 };
const skillPath = `${SKILL_ROOT}/experts/SKILL.md`;

function definition(name: string, description: string, properties: ToolDef['parameters']['properties'], required: string[] = []): ToolDef {
  return { name, description, dangerous: false, parameters: { type: 'object', properties, required, additionalProperties: false } };
}

const managerTools = [
  definition('experts.list', 'List expert friends with their specialty, responsibilities and assignment. List before delegating specialist work.', {
    includeArchived: { type: 'boolean' }
  }),
  definition('experts.inspect', 'Read an expert friend, its current assignment, owned Workers and scheduled tasks.', { expertId }, ['expertId']),
  definition('experts.create', 'Create an expert friend for a lasting specialty. Creation saves the profile without sending a model turn.', {
    name, specialty, functions, references, rootId: { type: 'string', description: 'Source folder in this workspace.' }
  }, ['name', 'specialty']),
  definition('experts.update', 'Update a friend’s name, specialty, responsibilities or references.', { expertId, name, specialty, functions, references }, ['expertId']),
  definition('experts.assign', 'Delegate one goal or follow up on its open assignment. A stored receipt means the message is saved, not that work has finished.', {
    expertId, goal: { type: 'string', minLength: 1, maxLength: 1200 },
    acceptance: { type: 'string', minLength: 1, maxLength: 1800 },
    instructions: { type: 'string', maxLength: 4500 }
  }, ['expertId', 'goal', 'acceptance']),
  definition('experts.setState', 'Pause, resume or archive an expert. Resolve owned Workers and enabled timers before archiving.', {
    expertId, state: { type: 'string', enum: ['active', 'paused', 'archived'] }
  }, ['expertId', 'state']),
  definition('experts.delete', 'Permanently delete one expert and its conversation after direct user confirmation. Take over any Workers and timers first.', { expertId }, ['expertId']),
  definition('experts.takeOver', 'Explicitly transfer one of the expert’s Workers or timers back to the workspace scheduler.', {
    expertId, target: { type: 'string', enum: ['worker', 'automation'] }, id: { type: 'string', minLength: 1 }
  }, ['expertId', 'target', 'id'])
];

export const EXPERT_FRIENDS_RUN_DOMAIN = buildRunToolDomain({
  prefix: 'experts.', purpose: 'Manage Expert Friends. Reuse a friend by user choice, responsibility or specialty before creating one. Only the workspace scheduler can manage friends.',
  skillPath
}, managerTools);

export const EXPERT_TOOL_DEFS = [
  ...managerTools,
  definition('experts.status', `Update the current assignment. Use working for a milestone, waiting for a condition, blocked for a decision, and completed for verified delivery. See ${skillPath}.`, {
    phase: { type: 'string', enum: ['working', 'waiting', 'blocked', 'completed'] },
    text: { type: 'string', minLength: 1, maxLength: 3000 }
  }, ['phase', 'text']),
  definition('experts.workers', `List, observe, stop, recover, or archive Workers assigned to this expert. See ${skillPath}.`, {
    action: { type: 'string', enum: ['list', 'observe', 'stop', 'recover', 'archive'] }, workerId
  }, ['action'])
];
