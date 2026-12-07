import type { ToolDef } from './types';
import { buildRunToolDomain, SKILL_ROOT } from './runFactory';
import { EXPERT_NAME_LIMIT } from '../../../shared/expertFriends';

const expertId = { type: 'string', minLength: 1, description: 'Exact expert ID from list.' };
const name = { type: 'string', minLength: 1, maxLength: EXPERT_NAME_LIMIT };
const workerId = { type: 'string', minLength: 1 };
const skillPath = `${SKILL_ROOT}/experts/SKILL.md`;

function definition(name: string, description: string, properties: ToolDef['parameters']['properties'], required: string[] = []): ToolDef {
  return { name, description, dangerous: false, parameters: { type: 'object', properties, required, additionalProperties: false } };
}

const managerTools = [
  definition('experts.list', 'List this workspace’s expert friends and their exact mailbox IDs.', {
    includeArchived: { type: 'boolean' }
  }),
  definition('experts.inspect', 'Read an expert friend, its owned Workers and scheduled tasks.', { expertId }, ['expertId']),
  definition('experts.create', 'Create an expert friend who can coordinate Workers. Creation saves the profile without sending a model turn.', {
    name, rootId: { type: 'string', description: 'Source folder in this workspace.' },
    instructions: { type: 'string', description: 'Optional persistent instructions for this expert’s system prompt. Send individual work requests through the mailbox.' }
  }, ['name']),
  definition('experts.update', 'Update an expert friend’s name.', { expertId, name }, ['expertId', 'name']),
  definition('experts.setState', 'Pause, resume or archive an expert. Resolve owned Workers and enabled timers before archiving.', {
    expertId, state: { type: 'string', enum: ['active', 'paused', 'archived'] }
  }, ['expertId', 'state']),
  definition('experts.delete', 'Permanently delete one expert and its conversation after direct user confirmation. Take over any Workers and timers first.', { expertId }, ['expertId']),
  definition('experts.takeOver', 'Explicitly transfer one of the expert’s Workers or timers back to the workspace scheduler.', {
    expertId, target: { type: 'string', enum: ['worker', 'automation'] }, id: { type: 'string', minLength: 1 }
  }, ['expertId', 'target', 'id'])
];

export const EXPERT_FRIENDS_RUN_DOMAIN = buildRunToolDomain({
  prefix: 'experts.', purpose: 'Manage Expert Friends in this workspace. Communicate with them through host.mail.send and host.mail.read. Only the workspace scheduler can manage friends.',
  skillPath
}, managerTools);

export const EXPERT_TOOL_DEFS = [
  ...managerTools,
  definition('experts.workers', `List, observe, stop, recover, or archive Workers assigned to this expert. See ${skillPath}.`, {
    action: { type: 'string', enum: ['list', 'observe', 'stop', 'recover', 'archive'] }, workerId
  }, ['action'])
];
