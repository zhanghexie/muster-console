/** Graph-only command and authoring contract; no runtime or user storage access. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-command-'));
try {
  const compile = createSharedCompiler(root, temp);
  const commands = await import(pathToFileURL(compile('shared/workflowCommand.ts')).href);
  const { validateWorkflowGraph } = await import(pathToFileURL(compile('shared/workflowGraph.ts')).href);
  const { WORKFLOW_TOOL_DEFS } = await import(pathToFileURL(compile('main/capabilities/catalog/workflow.ts')).href);
  const { compareVersions, readSkillVersion } = await import(pathToFileURL(compile('main/metaAgent/hostSkillProvision.ts')).href);
  assert.deepEqual(commands.parseWorkflowCommand('/workflow-new Collect evidence'), { kind: 'new', description: 'Collect evidence' });
  assert.deepEqual(commands.parseWorkflowCommand('/新建工作流'), { kind: 'new', description: '' });
  assert.deepEqual(commands.parseWorkflowCommand('/工作流 review objective'), { kind: 'run', name: 'review', args: 'objective' });
  assert.equal(commands.parseWorkflowCommand('/workflows'), null);
  const create = commands.expandWorkflowCommand({ kind: 'new', description: 'Verify delivery' });
  const run = commands.expandWorkflowCommand({ kind: 'run', name: 'review', args: 'objective' });
  assert.match(create, /graph\.json/); assert.match(create, /validate/);
  assert.match(create, /~\/\.muster\/skills\/workflow\/SKILL\.md/);
  assert.match(run, /graphInputs.*start/);
  assert.doesNotMatch(`${create}\n${run}`, /WORKFLOW\.md|run\.mjs|脚本 API/);
  assert.equal('WORKFLOW_DOC_FILE' in commands, false); assert.equal('WORKFLOW_SCRIPT_FILE' in commands, false);
  const skill = fs.readFileSync(path.join(root, 'resources/skills/workflow/SKILL.md'), 'utf8');
  const version = readSkillVersion(skill);
  assert.match(version ?? '', /^\d+(?:\.\d+)+$/);
  assert.ok(compareVersions(version, '0.1.41') >= 0, 'skill version supports upgrading to the graph-only contract');
  assert.doesNotMatch(skill, /WORKFLOW\.md|run\.mjs|wf\.(?:run|tool|delegate|ask|call)|smoke-import/);
  const example = /```json\s+([\s\S]*?)```/.exec(skill);
  assert.ok(example, 'authoring skill contains a complete graph example');
  const validation = validateWorkflowGraph(JSON.parse(example[1]));
  assert.deepEqual(validation.errors, []);
  const schedulerActions = WORKFLOW_TOOL_DEFS.filter(tool => !tool.schedulerHidden).map(tool => tool.name).sort();
  const workerActions = WORKFLOW_TOOL_DEFS.filter(tool => tool.schedulerHidden).map(tool => tool.name).sort();
  assert.deepEqual(schedulerActions, ['workflow.askHuman', 'workflow.cancel', 'workflow.get', 'workflow.list', 'workflow.reply', 'workflow.start', 'workflow.validate']);
  assert.deepEqual(workerActions, ['workflow.readOutput', 'workflow.submitOutput']);
  const validate = WORKFLOW_TOOL_DEFS.find(tool => tool.name === 'workflow.validate');
  // aa63cfbc 改写文案：仍只做静态校验并报告指纹/信任，不执行节点、不 import 用户代码。
  assert.match(validate.summary, /^Statically validate a graph workflow definition$/);
  assert.match(validate.description, /Validate graph\.json statically and report the definition fingerprint and trust state/);
  assert.doesNotMatch(validate.description, /executes? (?:the )?(?:nodes|graph)|imports user code|calls a model/i);
  assert.doesNotMatch(WORKFLOW_TOOL_DEFS.map(tool => `${tool.summary} ${tool.description}`).join('\n'), /WORKFLOW\.md|run\.mjs|workflow script|wf\.ask/);
  const feature = fs.readFileSync(path.join(root, 'docs/features/workflow-graphs.md'), 'utf8');
  assert.doesNotMatch(feature, /dynamic-workflow\.md|图和脚本|脚本运行继续/);
  console.log('ok: graph-only commands, scheduler actions, scoped Worker output tools and executable authoring example');
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
