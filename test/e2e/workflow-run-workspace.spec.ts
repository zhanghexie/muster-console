import { _electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { stableStringify } from '../../src/shared/workflow';
import { parseWorkflowGraphSnapshot, type WorkflowGraphDefinition, type WorkflowGraphSnapshot } from '../../src/shared/workflowGraph';
import { fixtureLlm } from './helpers/available-workers';

type WorkflowModelMessage = { role: string; content?: unknown; tool_call_id?: string };

function workflowModelText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap(part => part?.type === 'text' && typeof part.text === 'string' ? [part.text] : []).join('\n');
}

const repoRoot = path.resolve(__dirname, '../..');
const electronExecutable = createRequire(__filename)('electron') as string;

function launchEnv(instance: string): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(Object.entries(process.env)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX']) delete env[key];
  env.MUSTER_SANDBOX = '1';
  env.MUSTER_INSTANCE_ID = `${instance}-${process.pid}`;
  return env;
}

function readWorkflowRun(page: Page, workspaceId: string, runId: string) {
  return page.evaluate(async ({ workspaceId, runId }) => {
    const details = await window.api.workflow.runDetails(workspaceId, runId);
    return details && 'run' in details ? details : null;
  }, { workspaceId, runId });
}

function workflowDefinitionRow(sidebar: Locator, name: RegExp): Locator {
  return sidebar.locator('.workflow-sidebar-parent > .workflow-sidebar-item').and(sidebar.getByRole('button', { name }));
}

async function expectStacked(canvas: Locator, records: Locator): Promise<void> {
  await expect.poll(async () => {
    const graph = await canvas.boundingBox();
    const history = await records.boundingBox();
    return !!graph && !!history && history.y >= graph.y + graph.height &&
      Math.abs(history.x - graph.x) < 2 && Math.abs(history.width - graph.width) < 2;
  }).toBe(true);
}

async function expectCenteredNode(node: Locator): Promise<void> {
  await expect.poll(() => node.evaluate(element => {
    const scroller = element.closest<HTMLElement>('.workflow-graph-viewport')!;
    const canvas = scroller.getBoundingClientRect(), box = element.getBoundingClientRect();
    const x = box.left + box.width / 2 - canvas.left - scroller.clientLeft - scroller.clientWidth / 2;
    const y = box.top + box.height / 2 - canvas.top - scroller.clientTop - scroller.clientHeight / 2;
    return Math.max(Math.abs(x), Math.abs(y));
  })).toBeLessThanOrEqual(1);
}

async function expectFloatingBelowCanvas(workspace: Locator, canvas: Locator, card: Locator): Promise<void> {
  await expect.poll(async () => {
    const pane = await workspace.boundingBox();
    const graph = await canvas.boundingBox();
    const floating = await card.boundingBox();
    return !!pane && !!graph && !!floating && floating.y + floating.height > graph.y + graph.height + 20 &&
      floating.y >= pane.y - 1 && floating.y + floating.height <= pane.y + pane.height + 1;
  }).toBe(true);
}

async function expectDefinitionCanvas(page: Locator, canvas: Locator): Promise<void> {
  await expect(canvas).toBeVisible();
  await expect(page.getByRole('region', { name: '运行记录', exact: true })).toHaveCount(0);
  await expect(page.locator('.workflow-workspace-bottom')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '配置', exact: true })).toBeVisible();
  await expect.poll(async () => {
    const layout = (await page.locator('.workflow-definition-form').boundingBox())!;
    const dock = (await canvas.boundingBox())!;
    return Math.abs(layout.y + layout.height - dock.y - dock.height);
  }).toBeLessThan(2);
}

async function expectConfigurationOverCanvas(canvas: Locator, card: Locator): Promise<void> {
  await expect(card).toBeVisible();
  await settleLayout(card);
  const [graph, floating] = await Promise.all([canvas.boundingBox(), card.boundingBox()]);
  expect(floating!.x).toBeGreaterThanOrEqual(graph!.x);
  expect(floating!.x + floating!.width).toBeLessThanOrEqual(graph!.x + graph!.width + 1);
  expect(floating!.y + floating!.height).toBeLessThanOrEqual(graph!.y + graph!.height + 1);
  expect(floating!.y + floating!.height).toBeGreaterThan(graph!.y + graph!.height / 2);
}

async function settleLayout(locator: Locator): Promise<void> {
  await locator.evaluate(async element => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const animations: Animation[] = [];
    for (let parent: Element | null = element; parent; parent = parent.parentElement) {
      animations.push(...parent.getAnimations().filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity));
    }
    await Promise.allSettled(animations.map(animation => animation.finished));
  });
}

async function clickSessionBackdrop(page: Page, dialog: Locator): Promise<void> {
  await settleLayout(dialog);
  const bounds = (await dialog.boundingBox())!;
  await page.mouse.click(bounds.x / 2, bounds.y + bounds.height / 2);
}

async function expectWheelStaysLocal(page: Page, scroller: Locator, stationary: readonly Locator[]): Promise<void> {
  await settleLayout(scroller);
  const positions = () => Promise.all(stationary.map(locator => locator.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height, left: element.scrollLeft, top: element.scrollTop };
  })));
  const before = await positions();
  const top = await scroller.evaluate(element => element.scrollTop);
  const bounds = (await scroller.boundingBox())!;
  await page.mouse.move(bounds.x + 8, bounds.y + Math.min(40, bounds.height / 2));
  await page.mouse.wheel(0, 360);
  await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(top);
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => scroller.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeLessThan(2);
  await page.mouse.wheel(0, 360);
  await scroller.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await positions()).toEqual(before);
}

test('旧工作流文件和历史记录保留在磁盘，应用只加载图工作流', async ({}, info) => {
  const workspaceId = 'legacy-workflow-fixture';
  const runId = 'wf-legacy-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const definitions = path.join(root, '.muster', 'workflows', 'legacy-fixture');
  const records = path.join(root, '.muster', 'scheduler', 'workflow-runs');
  for (const dir of [definitions, records, userData]) fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(root, 'legacy-imported');
  const definitionFile = path.join(definitions, 'WORKFLOW.md');
  const entryFile = path.join(definitions, 'run.mjs');
  const recordFile = path.join(records, `${runId}.json`);
  const definition = '---\nname: legacy-fixture\ndescription: Retired fixture\n---\n';
  const entry = `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'executed'); export default async () => {};`;
  const fingerprint = createHash('sha256').update(definition).update('\0').update(entry).digest('hex').slice(0, 16);
  const now = Date.now();
  const record = JSON.stringify({
    version: 1, runId, name: 'legacy-fixture', workspaceId, depth: 0, status: 'running',
    args: {}, fingerprint, maxDelegates: 10, maxHours: 24,
    startedAt: now, updatedAt: now, log: [], memo: {}, delegates: 0, humanWaitMs: 0, resumes: 0
  });
  fs.writeFileSync(definitionFile, definition);
  fs.writeFileSync(entryFile, entry);
  fs.writeFileSync(recordFile, record);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'light', activeWorkspaceId: workspaceId, defaultCwd: root,
    workspaces: [{ id: workspaceId, name: '旧工作流隔离验证', path: root }],
    extensionTrust: { [workspaceId]: { 'workflow:legacy-fixture': fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  const app = await _electron.launch({
    executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: launchEnv('legacy-workflow')
  });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    const retained = await win.evaluate(async ({ ws, id }) => ({
      overview: await window.api.workflow.overview(ws),
      details: await window.api.workflow.runDetails(ws, id)
    }), { ws: workspaceId, id: runId });
    expect(retained.overview).toEqual({ workflows: [], active: [], recent: [] });
    expect(retained.details).toBeNull();
    await expect(win.getByRole('region', { name: '工作流', exact: true })).toHaveCount(0);
  } finally {
    await app.evaluate(({ app: owner }) => owner.exit()).catch(() => {});
    await app.close().catch(() => {});
  }
  expect(fs.existsSync(marker)).toBe(false);
  expect(fs.readFileSync(definitionFile, 'utf8')).toBe(definition);
  expect(fs.readFileSync(entryFile, 'utf8')).toBe(entry);
  expect(fs.readFileSync(recordFile, 'utf8')).toBe(record);
});

test('阻塞运行定位失败依赖，修复后重试并完成原运行', async ({}, info) => {
  const workspaceId = 'workflow-blocked-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'retry-evidence', name: '恢复依赖测试', architecture: 'sequential',
    nodes: [
      { id: 'source', name: '读取上游材料', type: 'read', config: { path: 'source.txt' } },
      { id: 'next', name: '读取下游材料', type: 'read', config: { path: 'next.txt' } },
    ],
    edges: [{ from: 'source', to: 'next' }],
    budget: { maxNodes: 2, maxConcurrency: 1, maxDurationMs: 60_000, maxExpansions: 0 },
  };
  const definitionDir = path.join(root, '.muster', 'workflows', definition.id);
  const source = path.join(root, 'source.txt');
  for (const dir of [userData, definitionDir, source]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, 'next.txt'), 'downstream evidence');
  fs.writeFileSync(path.join(definitionDir, 'graph.json'), JSON.stringify(definition));
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'light', activeWorkspaceId: workspaceId, defaultCwd: root,
    workspaces: [{ id: workspaceId, name: '阻塞恢复隔离验证', path: root }],
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
  }));
  const app = await _electron.launch({
    executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: launchEnv('workflow-blocked'),
  });
  try {
    const win = await app.firstWindow();
    const sidebar = win.getByRole('region', { name: '工作流', exact: true });
    await sidebar.getByRole('button', { name: /恢复依赖测试/ }).click();
    const overview = win.getByTestId('workflow-definition-workspace');
    await overview.getByRole('button', { name: '启动运行' }).click();
    await win.getByRole('dialog', { name: '启动运行' }).getByRole('button', { name: '确认启动' }).click();
    const run = win.getByTestId('workflow-run-workspace');
    await expect(sidebar.getByRole('button', { name: /恢复依赖测试.*已阻塞/ })).toBeVisible();
    await run.getByRole('button', { name: /^运行详情 已阻塞/ }).click();
    await expect(run.getByRole('button', { name: '查看阻塞节点' })).toBeVisible();
    await expect(run.getByRole('button', { name: '暂停运行' })).toHaveCount(0);
    await run.getByRole('button', { name: '查看阻塞节点' }).click();
    const card = run.getByRole('tabpanel', { name: '节点详情' });
    await expect(card).toContainText('依赖的交付条件未满足');
    await card.getByRole('button', { name: '查看失败节点 读取上游材料' }).click();
    await expect(card.getByRole('heading', { name: '读取上游材料' })).toBeVisible();
    fs.renameSync(source, path.join(root, 'old-source-directory'));
    fs.writeFileSync(source, 'upstream evidence');
    await card.getByRole('button', { name: '重试节点' }).click();
    await expect(run.getByRole('tab', { name: /读取下游材料.*已完成/ })).toBeVisible();
    await run.getByRole('button', { name: /^运行详情 已完成/ }).click();
    await expect(run.getByRole('dialog', { name: '运行详情' }).getByRole('button', { name: '查看阻塞节点' })).toHaveCount(0);
    const runs = await win.evaluate(ws => window.api.workflow.navigation(ws), workspaceId);
    expect(runs.runs).toHaveLength(1);
    const details = await readWorkflowRun(win, workspaceId, runs.runs[0].runId);
    expect(details?.run.graph?.nodes.source.attempts.map(attempt => attempt.status)).toEqual(['failed', 'succeeded']);
    expect(details?.run.graph?.nodes.next.output).toBe('downstream evidence');
  } finally {
    await app.evaluate(({ app: owner }) => owner.exit()).catch(() => {});
    await app.close().catch(() => {});
  }
});

test('图工作流原地查看 Worker，保留执行地图和评审材料', async ({}, info) => {
  const workspaceId = 'workflow-graph-fixture';
  const runId = 'wf-graph-sidebar-fixture';
  const workerId = '2a1a9332-3f6d-4e3b-bb5c-1cf19c9267cc';
  const auditWorkerId = '5d1ec087-421f-4dcf-8146-64e170b77915';
  const normalWorker = { id: '540e1daa-6555-43c2-88c2-6e06575e19d9', name: '独立普通会话' };
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const question = '批准这个测试定义继续运行？';
  const childDefinition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'fixture-read-evidence', name: '证据读取子流程', architecture: 'sequential',
    nodes: [{ id: 'read', name: '读取测试证据', type: 'read', config: { path: 'evidence.txt' } }],
    edges: [], budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 30_000, maxExpansions: 0 }
  };
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'fixture-approval', name: '图工作流端到端验收', architecture: 'team',
    roles: [{ id: 'lead', name: '发布负责人', responsibility: '汇总证据并协调候选产物', coordinator: true, routing: { tier: 'high' } }],
    inputs: [{ name: 'approved', type: 'boolean', default: true }],
    nodes: [
      { id: 'prepare', name: '准备候选产物', type: 'agent', task: '准备审批材料', roleId: 'lead', groupId: 'release', isolate: false },
      { id: 'gate', name: '人工审批', type: 'approval', config: { question, expiresAfterMs: 90_000 } },
      { id: 'verify', name: '调用证据读取子流程', type: 'workflow', config: { workflow: childDefinition.id } },
      { id: 'route', name: '条件检查', type: 'condition', config: { predicate: { path: 'input.approved', equals: true } } },
      { id: 'audit', name: '复查候选产物', type: 'agent', task: '复查预置候选产物', isolate: false }
    ],
    edges: [{ from: 'prepare', to: 'gate' }, { from: 'gate', to: 'verify' }, { from: 'verify', to: 'route' }, { from: 'route', to: 'audit' }],
    budget: { maxNodes: 5, maxConcurrency: 1, maxDurationMs: 120_000, maxExpansions: 0 }
  };
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  const childFingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(childDefinition)).digest('hex').slice(0, 16);
  const definitions = path.join(root, '.muster', 'workflows', definition.id);
  const childDirectory = path.join(root, '.muster', 'workflows', childDefinition.id);
  const runs = path.join(root, '.muster', 'scheduler', 'workflow-runs');
  for (const dir of [definitions, childDirectory, runs, userData]) fs.mkdirSync(dir, { recursive: true });
  // AI authors graph.json; a durable active record exercises the real host resume path
  // without depending on a model or a removed manual definition editor.
  fs.writeFileSync(path.join(definitions, 'graph.json'), JSON.stringify(definition));
  fs.writeFileSync(path.join(childDirectory, 'graph.json'), JSON.stringify(childDefinition));
  fs.writeFileSync(path.join(root, 'evidence.txt'), '子流程读取的测试证据');
  const now = Date.now();
  const preparedOutput = {
    verdict: '候选产物已准备好',
    findings: Array.from({ length: 20 }, (_, index) => ({
      check: `证据 ${index + 1}`,
      explanation: '该项验证通过，输出包含单独的技术细节和更长的路径以验证字段换行。'
    }))
  };
  const graph: WorkflowGraphSnapshot = {
    version: 'graph.v1', runId, definition, revision: 0, input: { approved: true },
    status: 'running', startedAt: now, updatedAt: now,
    nodes: {
      prepare: { id: 'prepare', status: 'succeeded', output: preparedOutput, attempts: [{
        id: 'prepare:1', creationKey: `${runId}:prepare:1`, startedAt: now - 1000, endedAt: now,
        status: 'succeeded', sessionId: workerId, sessionIds: [workerId]
      }] },
      gate: { id: 'gate', status: 'pending', attempts: [] },
      verify: { id: 'verify', status: 'pending', attempts: [] },
      route: { id: 'route', status: 'pending', attempts: [] },
      audit: { id: 'audit', status: 'succeeded', attempts: [{
        id: 'audit:1', creationKey: `${runId}:audit:1`, startedAt: now - 1000, endedAt: now,
        status: 'succeeded', sessionId: auditWorkerId, sessionIds: [auditWorkerId]
      }] }
    },
    expansions: {}, events: Array.from({ length: 28 }, (_, index) => ({
      seq: index + 1, at: now - 4000 + index, type: 'node.progress', nodeId: 'prepare', detail: `候选产物检查 ${index + 1}`
    }))
  };
  expect(parseWorkflowGraphSnapshot(graph, runId)).not.toBeNull();
  const activeRecord = {
    version: 1, runId, name: definition.id, workspaceId, depth: 0, status: 'running',
    args: { approved: true }, state: {}, fingerprint, maxDelegates: 10, maxHours: 24,
    startedAt: now, updatedAt: now, log: [], memo: {}, delegates: 0, humanWaitMs: 0,
    resumes: 0, sessions: [workerId, auditWorkerId], trigger: 'manual', graph
  };
  fs.writeFileSync(path.join(runs, `${runId}.json`), JSON.stringify(activeRecord));
  for (let index = 0; index < 16; index += 1) {
    const historyId = `wf-history-${index + 1}`;
    const startedAt = now - (index + 1) * 60_000;
    const endedAt = startedAt + 1_000;
    // Only these sandbox fixtures have enough rows to exercise wheel isolation.
    const historicalGraph: WorkflowGraphSnapshot = {
      ...graph, runId: historyId, status: 'succeeded', startedAt, updatedAt: endedAt, events: [],
      nodes: Object.fromEntries(definition.nodes.map(node => [node.id, { id: node.id, status: 'succeeded', attempts: [] }]))
    };
    fs.writeFileSync(path.join(runs, `${historyId}.json`), JSON.stringify({
      ...activeRecord, runId: historyId, status: 'completed', startedAt, updatedAt: endedAt, endedAt, sessions: [],
      graph: historicalGraph
    }));
  }
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId, defaultCwd: root,
    workspaces: [{ id: workspaceId, name: '图工作流测试', path: root }],
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint, [`workflow:${childDefinition.id}`]: childFingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  fs.writeFileSync(path.join(userData, 'sessions.json'), JSON.stringify([
    { id: workerId, name: '候选产物 Worker' }, { id: auditWorkerId, name: '复查 Worker' }, normalWorker
  ].map(session => ({ ...session, type: 'terminal', launchKind: 'agent', runtime: 'pi', workspaceId, cwd: root, createdAt: now, lifecycle: 'idle' }))));
  const app = await _electron.launch({
    executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: launchEnv('workflow-graph')
  });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    await expect.poll(async () => (await readWorkflowRun(win, workspaceId, runId))?.run.pendingAsk?.question).toBe(question);
    const boardEntry = win.locator('.chrome-gboard-btn');
    const board = win.getByRole('dialog', { name: '全局看板', exact: true });
    const filterEntry = board.getByRole('button', { name: '过滤', exact: true });
    const filter = win.getByRole('dialog', { name: '过滤', exact: true });
    const workflowSessions = filter.getByRole('checkbox', { name: '工作流会话', exact: true });
    const status = board.locator('.board-status-body');
    const normalCard = status.getByText(normalWorker.name, { exact: true });
    const prepareCard = status.getByText('候选产物 Worker', { exact: true });
    const auditCard = status.getByText('复查 Worker', { exact: true });
    await boardEntry.click();
    await expect(board).toHaveAttribute('data-mp-stage', 'in');
    await expect(normalCard).toBeVisible();
    await expect(prepareCard).toHaveCount(0);
    await expect(auditCard).toHaveCount(0);
    await filterEntry.click();
    await expect(filter).toHaveAttribute('data-mp-stage', 'in');
    await expect(workflowSessions).toHaveCount(0);
    await win.screenshot({ path: info.outputPath('board-workflow-filter-dark.png'), animations: 'disabled' });
    await filterEntry.click();
    await expect(filter).toBeHidden();
    await boardEntry.click();
    await expect(board).toBeHidden();

    const workflows = win.getByRole('region', { name: '工作流', exact: true });
    const workSessions = win.locator('.left-panel-scroll').getByText('工作会话', { exact: true });
    await expect(workflows).toBeVisible();
    await expect(workSessions).toBeVisible();
    const workflowsBounds = (await workflows.boundingBox())!;
    expect(workflowsBounds.y + workflowsBounds.height).toBeLessThanOrEqual((await workSessions.boundingBox())!.y);
    await workflowDefinitionRow(workflows, new RegExp(definition.name)).click();
    const definitionPage = win.getByTestId('workflow-definition-workspace');
    const overviewViewport = definitionPage.locator('.workflow-graph-viewport');
    const history = workflows.getByRole('list', { name: `${definition.name} 的运行记录`, exact: true });
    const runningRow = history.locator(`[data-workflow-run-id="${runId}"]`);
    await expect(definitionPage.getByRole('dialog', { name: '节点与角色', exact: true })).toBeHidden();
    await expectDefinitionCanvas(definitionPage, overviewViewport);
    await expect(runningRow).toContainText('待你答复');
    await win.screenshot({ path: info.outputPath('workflow-overview-history-dark.png'), animations: 'disabled' });
    const collapseRuns = workflows.getByRole('button', { name: `收起 ${definition.name} 的运行记录` });
    const chevron = collapseRuns.locator('.panel-header-chevron');
    await workflowDefinitionRow(workflows, new RegExp(definition.name)).locator('.workflow-sidebar-name').hover();
    await expect(chevron).toHaveCSS('opacity', '0');
    await collapseRuns.hover();
    await expect(chevron).toHaveCSS('opacity', '1');
    await collapseRuns.click();
    await expect(history).toHaveCount(0);
    await workflows.getByRole('button', { name: `展开 ${definition.name} 的运行记录` }).click();
    await runningRow.click();
    const run = win.getByTestId('workflow-run-workspace');
    await expect(run).toContainText(question);
    await expect(runningRow).toHaveAttribute('aria-current', 'page');
    const toolbar = win.getByRole('toolbar', { name: definition.name, exact: true });
    await expect(toolbar).toHaveAttribute('data-mp-stage', 'out');
    const topEdge = win.locator('.center-pane-toolbar-host').filter({ has: toolbar }).locator('.center-pane-toolbar-hotzone');
    await topEdge.hover({ position: { x: 20, y: 2 } });
    await expect(toolbar).toHaveAttribute('data-mp-stage', 'in');
    await expect(toolbar.getByRole('button', { name: '刷新', exact: true })).toBeVisible();
    const graphPage = run.getByRole('region', { name: '图工作流运行' });
    await expect(graphPage).toBeVisible();
    const viewport = graphPage.locator('.workflow-graph-viewport');
    const execution = graphPage.getByRole('region', { name: '执行记录' });
    await expect(execution).toContainText('准备候选产物');
    await expect(execution).toContainText('待你答复');
    await expect(graphPage.getByRole('tab', { name: /调用证据读取子流程.*待执行/ })).toBeVisible();
    await expect(execution.getByText('调用证据读取子流程', { exact: true })).toHaveCount(0);
    await execution.locator('summary').filter({ hasText: '准备候选产物' }).click();
    await expect(execution.locator('.workflow-output').getByText('候选产物已准备好', { exact: true })).toBeVisible();
    await expect(execution.getByText('后续分支', { exact: true })).toHaveCount(0);
    await expect(execution.getByText('原始数据', { exact: true })).toHaveCount(0);
    await expect(execution.locator('pre.workflow-node-json')).toHaveCount(0);
    const preparedNode = graphPage.getByRole('tab', { name: /准备候选产物/ });
    await expect(preparedNode).toHaveAttribute('aria-selected', 'true');
    await expectCenteredNode(preparedNode);
    await expect(execution.getByRole('button', { name: '还原执行记录' })).toBeVisible();
    await viewport.hover({ position: { x: 50, y: 12 } });
    await win.screenshot({ path: info.outputPath('workflow-execution-report-dark.png'), animations: 'disabled' });
    const executionScroll = execution.locator('.workflow-execution-report');
    await execution.getByText(/^步骤经过/).click();
    await expect(execution.getByRole('list', { name: '运行事件' })).toContainText('候选产物检查 28');
    await expectStacked(viewport, execution);
    await win.screenshot({ path: info.outputPath('workflow-step-timeline-dark.png'), animations: 'disabled' });
    await expectWheelStaysLocal(win, executionScroll, [run, viewport]);
    await viewport.hover({ position: { x: 50, y: 12 } });
    await expect(toolbar).toHaveAttribute('data-mp-stage', 'out');
    const scale = graphPage.getByText('100%', { exact: true });
    const beforeWheel = await viewport.evaluate(element => element.scrollTop);
    await win.mouse.wheel(0, 120);
    await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeGreaterThan(beforeWheel);
    await expect(scale).toBeVisible();
    await graphPage.getByRole('tab', { name: /人工审批/ }).click();
    const review = win.getByRole('dialog', { name: '人工审批', exact: true });
    await expect(review).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(review).toBeHidden();
    const details = run.getByRole('tabpanel', { name: '节点详情' });
    await expect(details).toHaveCount(0);
    const runSummary = graphPage.getByRole('button', { name: /^运行详情/ });
    const runOverview = run.getByRole('dialog', { name: '运行详情', exact: true });
    const beforeOverview = await viewport.boundingBox();
    await expect(run.getByText(fingerprint, { exact: true })).toHaveCount(0);
    await runSummary.click();
    await expect(runOverview).toContainText(fingerprint);
    expect(await viewport.boundingBox()).toEqual(beforeOverview);
    await runOverview.getByRole('button', { name: '暂停运行', exact: true }).click({ trial: true });
    await runOverview.getByRole('button', { name: '取消运行', exact: true }).click({ trial: true });
    await win.screenshot({ path: info.outputPath('workflow-run-details-dark.png'), animations: 'disabled' });
    await win.keyboard.press('Escape');
    await expect(runOverview).toBeHidden();
    expect(await viewport.boundingBox()).toEqual(beforeOverview);
    const workerNode = graphPage.getByRole('tab', { name: /准备候选产物/ });
    await workerNode.click();
    await expect(details).toContainText('发布负责人 · 协调者');
    await expect(details).toContainText('档位 high');
    await expect(details).toContainText('release');
    await expectFloatingBelowCanvas(run, viewport, details);
    const nodeOutput = details.getByRole('region', { name: '节点产物' });
    await expect(nodeOutput.getByText('候选产物已准备好', { exact: true })).toBeVisible();
    await nodeOutput.getByText('原始数据', { exact: true }).click();
    const outputBlock = nodeOutput.locator('pre.workflow-node-json');
    await expect(outputBlock).toBeVisible();
    expect(await outputBlock.textContent()).toBe(JSON.stringify(preparedOutput, null, 2));
    expect(await outputBlock.evaluate(element => element.clientHeight)).toBeGreaterThan(100);
    await nodeOutput.getByText('原始数据', { exact: true }).click();
    await expect(outputBlock).toHaveCount(0);
    const detailScroll = details.locator('.workflow-side-card-body');
    await detailScroll.evaluate(element => { element.scrollTop = 0; });
    await expectWheelStaysLocal(win, detailScroll, [run, viewport, executionScroll]);
    await win.mouse.wheel(0, -5000);
    await expect.poll(() => detailScroll.evaluate(element => element.scrollTop)).toBe(0);
    await win.screenshot({ path: info.outputPath('graph-team-worker-dark.png'), animations: 'disabled' });
    const retainedView = await viewport.evaluate(element => [element.scrollLeft, element.scrollTop]);
    await details.getByRole('button', { name: '打开会话 候选产物 Worker' }).click();
    const workerDialog = win.getByRole('dialog', { name: '候选产物 Worker', exact: true });
    await expect(workerDialog.locator(`.agent-chat-view[data-session-id="${workerId}"]`)).toBeVisible();
    await expect(workerDialog.locator('.center-pane-toolbar-host, .agent-chat-topbar')).toHaveCount(0);
    const composer = workerDialog.locator('.chat-input-shell [contenteditable="true"]');
    await composer.click();
    await expect(composer).toBeFocused();
    await win.screenshot({ path: info.outputPath('workflow-worker-dialog-dark.png'), animations: 'disabled' });
    await clickSessionBackdrop(win, workerDialog);
    await expect(workerDialog).toBeHidden();
    expect(await viewport.evaluate(element => [element.scrollLeft, element.scrollTop])).toEqual(retainedView);
    await expect(scale).toBeVisible();
    await expect(workerNode).toHaveAttribute('aria-selected', 'true');
    await workerNode.click();
    await expect(details).toBeVisible();
    await settleLayout(viewport);
    const blank = await viewport.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const x = Math.floor(bounds.left + 36);
      const y = Math.floor(bounds.bottom - 36);
      const hit = document.elementFromPoint(x, y);
      return {
        x, y,
        inCanvas: element.contains(hit),
        overlay: hit?.closest('[data-overlay-root]')?.getAttribute('class') ?? null,
        control: hit?.closest('[role="tab"], button')?.outerHTML.slice(0, 180) ?? null
      };
    });
    expect(blank).toMatchObject({ inCanvas: true, overlay: null, control: null });
    await win.mouse.click(blank.x, blank.y);
    await expect(details).toHaveCount(0);
    await workerNode.dblclick({ delay: 90 });
    await expect(workerDialog.locator(`.agent-chat-view[data-session-id="${workerId}"]`)).toBeVisible();
    await win.keyboard.press('Escape');
    await expect(workerDialog).toBeHidden();
    await expect(workerNode).toHaveAttribute('aria-selected', 'true');
    await expect(win.getByRole('button', { name: '调整运行计划', exact: true })).toHaveCount(0);
    await run.getByRole('button', { name: '查看评审材料', exact: true }).click();
    await review.getByRole('button', { name: '打开会话 候选产物 Worker', exact: true }).click();
    await expect(workerDialog).toBeVisible();
    await expect(review).toBeHidden();
    await clickSessionBackdrop(win, workerDialog);
    await expect(workerDialog).toBeHidden();
    await expect(review).toBeVisible();
    await review.getByRole('button', { name: '批准', exact: true }).click();
    await expect(runSummary).toHaveAccessibleName(/^运行详情 已完成/);
    await expect(review).toBeHidden();
    await expect(execution.getByText('调用证据读取子流程', { exact: true })).toBeVisible();
    const related = run.getByRole('navigation', { name: '关联运行' });
    await related.getByRole('button', { name: /证据读取子流程/ }).click();
    await run.getByRole('tab', { name: /读取测试证据/ }).click();
    await expect(run.getByRole('tabpanel', { name: '节点详情' })).toContainText('子流程读取的测试证据');
    await win.screenshot({ path: info.outputPath('graph-native-child.png'), animations: 'disabled' });
    await related.getByRole('button', { name: new RegExp(definition.name) }).click();
    await expect(run.getByRole('tab', { name: /调用证据读取子流程/ })).toBeVisible();
    await win.screenshot({ path: info.outputPath('graph-run-completed.png'), animations: 'disabled' });
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(640, 640);
      win.setSize(720, 760);
    });
    await expect.poll(() => run.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    const conditionRow = execution.getByRole('button', { name: /条件检查/ });
    await expect(conditionRow).toContainText('条件满足');
    await conditionRow.click();
    const conditionNode = graphPage.getByRole('tab', { name: /条件检查/ });
    await expect(conditionNode).toHaveAttribute('aria-selected', 'true');
    await expect(conditionNode).toBeInViewport();
    await expectCenteredNode(conditionNode);
    await win.screenshot({ path: info.outputPath('workflow-execution-report-light-narrow.png'), animations: 'disabled' });
    const auditNode = graphPage.getByRole('tab', { name: /复查候选产物/ });
    await auditNode.click();
    await expect(details.getByRole('button', { name: '打开会话 复查 Worker' })).toBeInViewport();
    await expect(details).toHaveAttribute('data-mp-stage', 'in');
    await expectFloatingBelowCanvas(run, viewport, details);
    await details.evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
    await win.screenshot({ path: info.outputPath('graph-run-light-narrow.png'), animations: 'disabled' });
    const workerBox = (await auditNode.boundingBox())!, cardBox = (await details.boundingBox())!;
    const left = Math.max(workerBox.x, cardBox.x), right = Math.min(workerBox.x + workerBox.width, cardBox.x + cardBox.width);
    const top = Math.max(workerBox.y, cardBox.y), bottom = Math.min(workerBox.y + workerBox.height, cardBox.y + cardBox.height);
    expect(right - left).toBeGreaterThan(20);
    expect(bottom - top).toBeGreaterThan(20);
    const overlap = { x: (left + right) / 2, y: (top + bottom) / 2 };
    expect(await win.evaluate(point => !!document.elementFromPoint(point.x, point.y)?.closest('.workflow-graph-details'), overlap)).toBe(true);
    await details.getByRole('button', { name: '关闭节点详情' }).click();
    await expect(details).toHaveCount(0);
    await win.mouse.dblclick(overlap.x, overlap.y, { delay: 120 });
    const narrowWorker = win.getByRole('dialog', { name: '复查 Worker', exact: true });
    await expect(narrowWorker.locator(`.agent-chat-view[data-session-id="${auditWorkerId}"]`)).toBeVisible();
    await win.screenshot({ path: info.outputPath('workflow-worker-dialog-light-narrow.png'), animations: 'disabled' });
    await clickSessionBackdrop(win, narrowWorker);
    await expect(narrowWorker).toBeHidden();
    await boardEntry.click();
    await expect(board).toHaveAttribute('data-mp-stage', 'in');
    await filterEntry.click();
    await expect(filter).toHaveAttribute('data-mp-stage', 'in');
    await expect(workflowSessions).toHaveCount(0);
    await win.screenshot({ path: info.outputPath('board-workflow-filter-default-light-narrow.png'), animations: 'disabled' });
  } finally {
    await app.evaluate(({ app: owner }) => owner.exit()).catch(() => {});
    await app.close().catch(() => {});
  }
});

test('在审批节点阅读主持裁决和各项评审后，拒绝并运行整改分支', async ({}, info) => {
  const workspaceId = 'workflow-team-review-fixture';
  const runId = 'wf-team-review-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const profile = path.join(info.outputDir, 'home');
  const roaming = path.join(profile, 'AppData', 'Roaming');
  const local = path.join(profile, 'AppData', 'Local');
  const question = '是否接受主持人的裁决并出具纪要？';
  const verdict = '暂缓上线。先修复本地草稿丢失，再补充失败重试验证。';
  const reviewers = [
    { id: 'security', name: '安全评审', text: '本地草稿需要加密存储。' },
    { id: 'performance', name: '性能评审', text: '重试间隔应随连续失败次数递增。' },
    { id: 'maintainability', name: '可维护性评审', text: '补充错误码和重试边界测试。' },
  ];
  const longerReview = Array.from({ length: 24 }, (_, index) => `测试案例 ${index + 1}：记录保存失败时保留本地版本，恢复后重新同步。`).join('\n\n');
  const omitted = '独立任务的无关输出';
  const minutes = '已出具评审会议纪要。';
  const checklist = '整改清单：修正保存逻辑并补充重试测试。';
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'fixture-team-review', name: '模拟团队评审会', architecture: 'team',
    nodes: [
      ...reviewers.map(({ id, name }) => ({ id, name, type: 'agent' as const, task: '执行独立评审', isolate: false })),
      { id: 'chair', name: '主持人裁决', type: 'agent', task: '汇总评审意见并给出裁决', isolate: false },
      { id: 'gate', name: '你确认裁决', type: 'approval', config: { question, expiresAfterMs: 120_000 } },
      { id: 'minutes', name: '会议纪要', type: 'read', config: { path: 'minutes.txt' } },
      { id: 'checklist', name: '整改清单', type: 'read', config: { path: 'checklist.txt' } },
      { id: 'unrelated', name: '独立任务', type: 'agent', task: '独立执行无关任务', isolate: false },
    ],
    edges: [
      ...reviewers.map(({ id }) => ({ from: id, to: 'chair' })),
      { from: 'chair', to: 'gate' },
      { from: 'gate', to: 'minutes', when: 'always', condition: { path: '$', equals: true } },
      { from: 'gate', to: 'checklist', when: 'failure' },
    ],
    budget: { maxNodes: 8, maxConcurrency: 3, maxDurationMs: 120_000, maxExpansions: 0 },
  };
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  const graphPath = path.join(root, '.muster', 'workflows', definition.id, 'graph.json');
  const runs = path.join(root, '.muster', 'scheduler', 'workflow-runs');
  for (const dir of [path.dirname(graphPath), runs, userData, roaming, local, path.join(profile, 'Documents'), path.join(profile, 'Desktop')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(graphPath, JSON.stringify(definition));
  fs.writeFileSync(path.join(root, 'minutes.txt'), minutes);
  fs.writeFileSync(path.join(root, 'checklist.txt'), checklist);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId, defaultCwd: root,
    workspaces: [{ id: workspaceId, name: '隔离评审验证', path: root }],
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
  }));
  const now = Date.now();
  const succeeded = (id: string, output: unknown, startedAt = now - 2000, endedAt = now - 1000): WorkflowGraphSnapshot['nodes'][string] => ({
    id, status: 'succeeded', output, startedAt, endedAt,
    attempts: [{ id: `${id}:1`, creationKey: `${runId}:${id}:1`, startedAt, endedAt, status: 'succeeded', output }],
  });
  const graph: WorkflowGraphSnapshot = {
    version: 'graph.v1', runId, definition, revision: 0, input: {}, status: 'running', startedAt: now, updatedAt: now,
    nodes: {
      ...Object.fromEntries(reviewers.map(({ id, text }) => [id, succeeded(id, {
        text: id === 'maintainability' ? `${text}\n\n${longerReview}` : text,
      })])),
      chair: succeeded('chair', { text: JSON.stringify({ verdict, blockers: ['草稿写入没有原子性保证'] }) }, now - 1000, now),
      gate: { id: 'gate', status: 'pending', attempts: [] },
      minutes: { id: 'minutes', status: 'pending', attempts: [] },
      checklist: { id: 'checklist', status: 'pending', attempts: [] },
      unrelated: succeeded('unrelated', { text: omitted }),
    },
    expansions: {}, events: [],
  };
  expect(parseWorkflowGraphSnapshot(graph, runId)).not.toBeNull();
  fs.writeFileSync(path.join(runs, `${runId}.json`), JSON.stringify({
    version: 1, runId, name: definition.id, workspaceId, depth: 0, status: 'running',
    args: {}, state: {}, fingerprint, maxDelegates: 10, maxHours: 24,
    startedAt: now, updatedAt: now, log: [], memo: {}, delegates: 0, humanWaitMs: 0,
    resumes: 0, sessions: [], trigger: 'manual', graph,
  }));

  const app = await _electron.launch({
    executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: { ...launchEnv('workflow-team-review'), USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local,
      XDG_CONFIG_HOME: path.join(profile, '.config'), XDG_DATA_HOME: path.join(profile, '.local', 'share'),
      XDG_CACHE_HOME: path.join(profile, '.cache') },
  });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    const readRun = () => readWorkflowRun(win, workspaceId, runId);
    await expect.poll(async () => (await readRun())?.run.pendingAsk?.question).toBe(question);
    const sidebar = win.getByRole('region', { name: '工作流', exact: true });
    await workflowDefinitionRow(sidebar, /模拟团队评审会/).click();
    await sidebar.locator(`[data-workflow-run-id="${runId}"]`).click();
    const run = win.getByTestId('workflow-run-workspace');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(640, 480);
      win.setSize(960, 540);
    });
    await expect.poll(() => run.locator('.workflow-graph-viewport').evaluate(element => element.clientHeight)).toBeGreaterThanOrEqual(150);
    await expect.poll(() => run.evaluate(element => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
    await expect(run.getByRole('button', { name: '定位待处理节点' })).toBeInViewport();
    await run.getByRole('button', { name: '还原执行记录' }).click();
    await run.getByRole('button', { name: '展开执行记录' }).click();
    await expect.poll(() => run.locator('.workflow-graph-viewport').evaluate(element => element.clientHeight)).toBeGreaterThanOrEqual(150);
    await win.screenshot({ path: info.outputPath('workflow-team-run-short.png'), animations: 'disabled' });
    const reviewEntry = run.getByRole('button', { name: '查看评审材料', exact: true });
    await expect(reviewEntry).toBeInViewport();
    await run.getByRole('tab', { name: /你确认裁决/ }).click();
    const review = win.getByRole('dialog', { name: '你确认裁决', exact: true });
    await expect(review).toContainText(question);
    const chair = review.locator('.workflow-review-primary');
    await expect(chair.getByRole('heading', { name: '主持人裁决', exact: true })).toBeVisible();
    await expect(chair.locator('dt').filter({ hasText: /^verdict$/ })).toBeVisible();
    await expect(chair.getByText(verdict, { exact: true })).toBeVisible();
    await expect(chair.locator('dt').filter({ hasText: /^blockers$/ })).toBeVisible();
    await expect(chair.getByRole('listitem').filter({ hasText: '草稿写入没有原子性保证' })).toBeVisible();
    await expect(review).not.toContainText(omitted);

    for (const reviewer of reviewers) {
      await review.locator('summary', { hasText: reviewer.name }).click();
      await expect(review.getByText(reviewer.text, { exact: false })).toBeVisible();
    }
    await review.locator('summary', { hasText: '可维护性评审' }).click();
    const accept = review.getByRole('button', { name: '批准', exact: true });
    const reject = review.getByRole('button', { name: '拒绝', exact: true });
    await expect(accept).toBeInViewport();
    await expect(reject).toBeInViewport();
    await expect(accept).toBeEnabled();
    await expect(reject).toBeEnabled();
    await win.screenshot({ path: info.outputPath('workflow-team-review-dark.png'), animations: 'disabled' });
    await win.keyboard.press('Escape');
    await expect(review).toBeHidden();
    await reviewEntry.click();
    await expect(review).toBeVisible();
    await win.mouse.click(4, 80);
    await expect(review).toBeHidden();
    await reviewEntry.click();
    await expect(review).toBeVisible();
    // A native close event can also be emitted without a cancel request.
    await review.evaluate((element: HTMLDialogElement) => element.close());
    await expect(win.locator('dialog.workflow-review-dialog')).toHaveCount(0);
    await reviewEntry.click();
    await expect(review).toBeVisible();

    await win.evaluate(() => window.api.themes.activate('light'));
    await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(640, 640);
      win.setSize(720, 760);
    });
    await expect(review.getByText(verdict, { exact: false })).toBeVisible();
    await expect(reject).toBeInViewport();
    await win.screenshot({ path: info.outputPath('workflow-team-review-light-narrow.png'), animations: 'disabled' });
    await review.locator('summary', { hasText: '可维护性评审' }).click();
    const materials = review.locator('.workflow-review-scroll');
    const beforeScroll = await materials.evaluate(element => element.scrollTop);
    await materials.hover();
    await win.mouse.wheel(0, 460);
    await expect.poll(() => materials.evaluate(element => element.scrollTop)).toBeGreaterThan(beforeScroll);
    await expect(accept).toBeInViewport();
    await expect(reject).toBeInViewport();
    await reject.click();
    await expect(review).toBeHidden();
    await expect.poll(async () => (await readRun())?.run.graph).toMatchObject({
      status: 'succeeded', nodes: { gate: { status: 'failed', errorCode: 'approval_rejected' },
        minutes: { status: 'skipped' }, checklist: { status: 'succeeded' } },
    });
    await expect(reviewEntry).toHaveCount(0);
    await run.getByRole('tab', { name: /你确认裁决/ }).click();
    await expect(review.getByText('已拒绝', { exact: true })).toBeVisible();
    await expect(accept).toHaveCount(0);
    await expect(reject).toHaveCount(0);
  } finally {
    await app.evaluate(({ app: owner }) => owner.exit()).catch(() => {});
    await app.close().catch(() => {});
  }
});

test('未运行的图也有侧栏入口，在同一页面修改配置、启动并查看记录', async ({}, info) => {
  const workspaceId = 'workflow-config-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'fixture-configuration', name: '原始配置工作流', architecture: 'single',
    inputs: [
      { name: 'file', type: 'string', required: true },
      { name: 'flag', type: 'boolean', default: false },
      ...Array.from({ length: 10 }, (_, index) => ({ name: `option${index + 1}`, type: 'string' as const, default: '保留的默认值' }))
    ],
    nodes: [{ id: 'read', name: '读取配置指定的文件', type: 'read', config: { bindings: { path: 'input.file' } } }],
    edges: [], budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 30_000, maxExpansions: 0 }
  };
  const dir = path.join(root, '.muster', 'workflows', definition.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(root, 'configured.txt'), 'from-saved-default');
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId, defaultCwd: root,
    workspaces: [{ id: workspaceId, name: '工作流配置验证', path: root }],
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  const app = await _electron.launch({
    executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: launchEnv('workflow-definition')
  });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    const sidebar = win.getByRole('region', { name: '工作流', exact: true });
    await expect(sidebar).toHaveCount(0);
    fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(definition));
    await sidebar.getByRole('button', { name: /原始配置工作流/ }).click();
    const page = win.getByTestId('workflow-definition-workspace');
    await expect(page.getByText('已信任', { exact: true })).toBeVisible();
    const graphViewport = page.locator('.workflow-graph-viewport');
    const openConfig = page.getByRole('button', { name: '配置', exact: true });
    const config = page.getByRole('dialog', { name: '节点与角色', exact: true });
    const closeConfig = config.getByRole('button', { name: '关闭配置' });
    const settings = page.getByRole('region', { name: '工作流设置' });
    const save = page.getByRole('button', { name: '保存全部' });
    await expect(config).toBeHidden();
    await expectDefinitionCanvas(page, graphViewport);
    await expect(settings).toBeHidden();
    await openConfig.click();
    await expect(settings).toBeVisible();
    await expect(save).toBeHidden();
    await page.getByRole('button', { name: '节点与角色', exact: true }).click();
    await expect(config).toBeVisible();
    await expectConfigurationOverCanvas(graphViewport, config);
    await page.getByRole('button', { name: '启动运行', exact: true }).click({ trial: true });
    await expect.poll(() => closeConfig.locator('svg').evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThanOrEqual(14);
    await expect(config.getByLabel('显示名称')).toHaveCount(0);
    await closeConfig.click();
    await expect(config).toBeHidden();
    await page.getByRole('button', { name: '原始配置工作流', exact: true }).click();
    await expect(settings.getByLabel('显示名称')).toBeFocused();
    // Trimming the name yields the same fingerprint. Save-and-continue must keep the trusted version.
    await settings.getByLabel('显示名称').fill('原始配置工作流 ');
    await page.getByRole('button', { name: '启动运行', exact: true }).click();
    await win.getByRole('button', { name: '保存全部并继续' }).click();
    const launchPreview = win.getByRole('dialog', { name: '启动运行', exact: true });
    await launchPreview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(launchPreview).toBeHidden();
    await expect(save).toBeHidden();
    await expect(page.getByText('已信任', { exact: true })).toBeVisible();
    await settings.getByLabel('显示名称').fill('已配置的工作流');
    const frequency = settings.getByRole('group', { name: '定时频率', exact: true });
    await frequency.getByRole('button', { name: '每周', exact: true }).click();
    await settings.getByText('周一', { exact: true }).click();
    await settings.getByText('周五', { exact: true }).click();
    await settings.getByRole('combobox', { name: '执行小时', exact: true }).click();
    await win.getByRole('option', { name: '08', exact: true }).click();
    const scheduleSession = settings.getByRole('combobox', { name: '定时会话', exact: true });
    await scheduleSession.click();
    await win.getByRole('option', { name: '继续上次会话', exact: true }).click();
    await expect.poll(() => scheduleSession.evaluate(element => {
      const picker = getComputedStyle(element, '::picker(select)');
      return picker.display === 'none' || picker.opacity === '0';
    })).toBe(true);
    await settings.getByLabel('file', { exact: true }).fill('configured.txt');
    await page.getByRole('button', { name: '启动运行', exact: true }).click();
    await win.getByRole('button', { name: '保存全部并继续' }).click();
    await expect(launchPreview).toContainText('默认值 configured.txt');
    await launchPreview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(launchPreview).toBeHidden();
    await expect(page.getByText('已修改，待确认', { exact: true })).toBeVisible();
    const savedSchedule = () => win.evaluate(async ({ id, workflowId }) => {
      const details = await window.api.workflow.definitionDetails(id, workflowId);
      return { schedule: details?.schedule, mode: details?.scheduleSessionMode };
    }, { id: workspaceId, workflowId: definition.id });
    expect(await savedSchedule()).toEqual({ schedule: 'weekly 1,5 08:00', mode: 'reuse' });
    await win.screenshot({ path: info.outputPath('definition-weekly-schedule-dark.png'), animations: 'disabled' });
    await frequency.getByRole('button', { name: '固定间隔', exact: true }).click();
    await settings.getByLabel('间隔时长').fill('10');
    await save.click();
    await expect(page.getByRole('heading', { name: '已配置的工作流' })).toBeVisible();
    await expect(sidebar.getByRole('button', { name: /已配置的工作流/ })).toHaveCount(1);
    await expect(page.getByText('已修改，待确认', { exact: true })).toBeVisible();
    await expect(settings.getByLabel('file', { exact: true })).toHaveValue('configured.txt');
    await expect(settings.getByRole('combobox', { name: '定时会话', exact: true })).toHaveValue('reuse');
    await expect.poll(savedSchedule).toEqual({ schedule: 'every 10m', mode: 'reuse' });
    await win.screenshot({ path: info.outputPath('definition-configuration-dark.png'), animations: 'disabled' });
    await expect(config).toBeHidden();
    const trustEntry = page.getByRole('button', { name: '信任', exact: true });
    await trustEntry.click();
    const trustReview = win.getByRole('dialog', { name: '信任工作流版本' });
    await expect(trustReview).toContainText('每 10 分钟');
    const updatedFingerprint = await win.evaluate(async ({ ws, name, oldFingerprint }) => {
      const current = await window.api.workflow.definitionDetails(ws, name);
      const acceptedOldVersion = await window.api.workflow.trust(ws, name, oldFingerprint).catch(() => false);
      return { version: current?.definition?.fingerprint, acceptedOldVersion };
    }, { ws: workspaceId, name: definition.id, oldFingerprint: fingerprint });
    expect(updatedFingerprint.acceptedOldVersion).toBe(false);
    expect(updatedFingerprint.version).not.toBe(fingerprint);
    await expect(trustReview).toContainText(updatedFingerprint.version!);
    await trustReview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(trustReview).toBeHidden();
    await expect(page.getByText('已修改，待确认', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '启动运行', exact: true }).click();
    const start = win.getByRole('dialog', { name: '启动运行' });
    await expect(start.getByText('默认值 configured.txt')).toBeVisible();
    const flag = start.getByRole('combobox', { name: 'flag', exact: true });
    const confirmStart = start.getByRole('button', { name: '确认启动' });
    const versionReview = win.getByRole('dialog', { name: /工作流已修改，确认运行/ });
    await flag.selectOption('true');
    await confirmStart.click();
    await expect(versionReview).toContainText(updatedFingerprint.version!);
    await expect(start).toBeHidden();
    await expect(win.locator('#root')).not.toHaveAttribute('inert', '');
    await expect(win.locator('.workflow-definition-start-dialog')).toHaveCount(0);
    await expect(win.locator('.agent-float.is-expanded')).toHaveCount(0);
    await win.screenshot({ path: info.outputPath('definition-start-version-review-dark.png'), animations: 'disabled' });
    await versionReview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(versionReview).toBeHidden();
    await expect(flag).toHaveValue('true');
    await expect(page.getByText('已修改，待确认', { exact: true })).toBeVisible();
    await confirmStart.click();
    await expect(start).toBeHidden();
    await versionReview.getByRole('button', { name: '确认执行', exact: true }).click();
    const run = win.getByTestId('workflow-run-workspace');
    await expect(run.getByRole('button', { name: /^运行详情 已完成/ })).toBeVisible();
    await run.getByRole('tab', { name: /读取配置指定的文件/ }).click();
    const node = run.getByRole('tabpanel', { name: '节点详情' });
    await expect(node).toContainText('from-saved-default');
    await node.getByText('运行输入', { exact: true }).click();
    const flagOutput = node.locator('dl.workflow-output-fields > div').filter({ has: win.getByText('flag', { exact: true }) }).locator('dd');
    await expect(flagOutput).toHaveText('是');
    const history = sidebar.getByRole('list', { name: '已配置的工作流 的运行记录' });
    const completedRow = history.getByRole('button', { name: /^查看运行 .*已完成/ });
    await expect(completedRow).toHaveAttribute('aria-current', 'page');
    const back = win.getByRole('button', { name: '返回工作流', exact: true });
    await win.locator('.center-pane-toolbar-host').filter({ has: back }).locator('.center-pane-toolbar-hotzone').hover({ position: { x: 20, y: 2 } });
    await back.click();
    await expect(completedRow).toBeVisible();
    await expect(page.getByText('已信任', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '默认参数 12 项' }).click();
    await expect(settings.getByRole('combobox', { name: 'flag' })).toHaveValue('false');
    await page.getByRole('button', { name: '关闭配置' }).click();
    await expect(config).toBeHidden();
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(640, 640);
      win.setSize(840, 760);
    });
    await expect.poll(() => page.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expectDefinitionCanvas(page, graphViewport);
    await expect.poll(() => completedRow.locator('time').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const definitionToolbar = win.getByRole('toolbar', { name: '已配置的工作流' });
    const definitionHotzone = win.locator('.center-pane-toolbar-host').filter({ has: definitionToolbar }).locator('.center-pane-toolbar-hotzone');
    const hotzoneBounds = (await definitionHotzone.boundingBox())!;
    await win.mouse.move(hotzoneBounds.x + 20, hotzoneBounds.y + 2);
    await expect(definitionToolbar).toHaveAttribute('data-mp-stage', 'in');
    const toolbarBounds = (await definitionToolbar.boundingBox())!;
    expect((await page.locator('.workflow-definition-header').boundingBox())!.y).toBeGreaterThanOrEqual(toolbarBounds.y + toolbarBounds.height);
    await win.screenshot({ path: info.outputPath('definition-history-light-narrow.png'), animations: 'disabled' });
    await openConfig.click();
    const body = page.locator('.workflow-side-card-body');
    await settings.getByLabel('间隔时长').fill('15');
    await expect(save).toBeInViewport();
    await scheduleSession.scrollIntoViewIfNeeded();
    await win.screenshot({ path: info.outputPath('definition-schedule-light-narrow.png'), animations: 'disabled' });
    await expectWheelStaysLocal(win, body, [page, graphViewport]);
    await expect(save).toBeInViewport();
    await win.screenshot({ path: info.outputPath('definition-configuration-light-narrow.png'), animations: 'disabled' });

    const scopedDefinition: WorkflowGraphDefinition = {
      ...definition, id: 'scope-preview', name: '授权范围检查', architecture: 'sequential', inputs: [],
      nodes: [
        { id: 'check', name: '运行检查', type: 'command', config: { command: 'node', args: ['--version'] } },
        { id: 'inspect', name: '查看状态', type: 'tool', config: { tool: 'host.sessions.observe', params: { view: 'minimal' } } }
      ],
      edges: [{ from: 'check', to: 'inspect' }], budget: { ...definition.budget, maxNodes: 2 }
    };
    const scopeDirectory = path.join(path.dirname(dir), scopedDefinition.id);
    fs.mkdirSync(scopeDirectory, { recursive: true });
    fs.writeFileSync(path.join(scopeDirectory, 'graph.json'), JSON.stringify(scopedDefinition));
    await sidebar.getByRole('button', { name: /授权范围检查/ }).click();
    await page.getByRole('button', { name: '信任', exact: true }).click();
    await expect(trustReview).toContainText('node');
    await expect(trustReview).toContainText('--version');
    await expect(trustReview).toContainText('host.sessions.observe');
    await win.screenshot({ path: info.outputPath('workflow-trust-scope-light.png'), animations: 'disabled' });
    await trustReview.getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByText('未信任', { exact: true })).toBeVisible();
  } finally {
    await app.evaluate(({ app: owner }) => owner.exit()).catch(() => {});
    await app.close().catch(() => {});
  }
});

test('编辑现有节点的提示词和 Harness 后，新旧运行保留各自版本与相同拓扑', async ({}, info) => {
  const workspaceId = 'workflow-node-edit-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const profile = path.join(info.outputDir, 'home');
  const roaming = path.join(profile, 'AppData', 'Roaming');
  const local = path.join(profile, 'AppData', 'Local');
  const question = '批准开始审阅吗？';
  const editedQuestion = '是否批准按新审阅要求继续？';
  const oldTask = '审阅批准的变更。';
  const task = '审阅批准的变更。\n列出风险、对应证据和建议。';
  const responsibility = '独立核对证据并写出结论。';
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'workflow-edited-node-fixture', name: '节点配置验收', architecture: 'team',
    roles: [{ id: 'auditor', name: '审阅者', responsibility: '审阅交付内容', coordinator: true }],
    nodes: [
      { id: 'approve', name: '批准审阅', type: 'approval', config: { question, expiresAfterMs: 120_000 } },
      { id: 'review', name: '审阅变更', type: 'agent', task: oldTask, roleId: 'auditor', groupId: 'review', isolate: false },
    ],
    edges: [{ from: 'approve', to: 'review', when: 'success', condition: { path: 'approved', equals: true } }],
    budget: { maxNodes: 2, maxConcurrency: 1, maxDurationMs: 120_000, maxExpansions: 0 },
  };
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  const graphPath = path.join(root, '.muster', 'workflows', definition.id, 'graph.json');
  for (const dir of [path.dirname(graphPath), userData, roaming, local, path.join(profile, 'Documents'), path.join(profile, 'Desktop')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(graphPath, JSON.stringify(definition));
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', defaultRuntime: 'pi', defaultCwd: root, activeWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: '隔离节点配置测试', path: root }], llm: fixtureLlm,
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
  }));
  const app = await _electron.launch({
    executablePath: electronExecutable,
    args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: { ...launchEnv('workflow-node-edit'), USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local,
      XDG_CONFIG_HOME: path.join(profile, '.config'), XDG_DATA_HOME: path.join(profile, '.local', 'share'),
      XDG_CACHE_HOME: path.join(profile, '.cache') },
  });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    const row = win.getByRole('region', { name: '工作流', exact: true }).getByRole('button', { name: /节点配置验收/ });
    const page = win.getByTestId('workflow-definition-workspace');
    const run = win.getByTestId('workflow-run-workspace');
    const config = page.getByRole('dialog', { name: '节点与角色', exact: true });
    const settings = config;
    const editObject = settings.getByRole('combobox', { name: '编辑对象', exact: true });
    const topology = page.getByRole('region', { name: '工作流结构', exact: true });
    const canvas = topology.locator('.workflow-graph-viewport');
    const workerNode = topology.getByRole('tab', { name: /审阅变更/ });
    const gateNode = topology.getByRole('tab', { name: /批准审阅/ });
    const clickCanvasNode = async (node: typeof workerNode) => {
      await expect(node).toBeInViewport({ ratio: .99 });
      const hitPoint = () => node.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2;
        const y = bounds.top + bounds.height / 2;
        return element.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
      });
      await expect.poll(hitPoint).not.toBeNull();
      const point = (await hitPoint())!;
      await win.mouse.click(point.x, point.y);
    };
    const expectUnclippedNodes = (message: string) => expect.poll(() => canvas.evaluate(element => {
      const viewport = element.getBoundingClientRect();
      return [...element.querySelectorAll('[data-node-id]')].flatMap(node => {
        const bounds = node.getBoundingClientRect();
        const horizontal = [bounds.left - viewport.left, bounds.right - viewport.left - element.clientWidth];
        const vertical = [bounds.top - viewport.top, bounds.bottom - viewport.top - element.clientHeight];
        if (horizontal[0] >= -1 && horizontal[1] <= 2 && vertical[0] >= -1 && vertical[1] <= 2) return [];
        return [{ node: node.getAttribute('data-node-id'), horizontal, vertical, scrollLeft: element.scrollLeft, scrollTop: element.scrollTop }];
      });
    }), { message }).toEqual([]);
    const readDefinition = () => win.evaluate(({ ws, id }) => window.api.workflow.definitionDetails(ws, id),
      { ws: workspaceId, id: definition.id });
    const readRun = (id: string) => readWorkflowRun(win, workspaceId, id);
    const startAtApproval = async (expectedQuestion: string) => {
      await page.getByRole('button', { name: '启动运行', exact: true }).click();
      await win.getByRole('dialog', { name: '启动运行' }).getByRole('button', { name: '确认启动' }).click();
      await expect(run.getByText(expectedQuestion, { exact: true })).toBeVisible();
    };

    await row.click();
    await expect(config).toBeHidden();
    await expect(workerNode).toBeInViewport({ ratio: .99 });
    await expect(gateNode).toBeInViewport({ ratio: .99 });
    await expect(topology.locator('.workflow-graph-edges > g > path')).toHaveCount(1);
    await expectUnclippedNodes('首次打开工作流时，整个两节点拓扑均在可操作画布内');
    await startAtApproval(question);
    const oldRunId = (await readDefinition())?.runs[0]?.runId;
    expect(oldRunId).toBeTruthy();
    await row.click();
    await expect(run).toBeHidden();
    await expect(workerNode).toBeInViewport({ ratio: .99 });
    await expectUnclippedNodes('从待审批运行返回配置后，拓扑位置仍完整可见');
    await clickCanvasNode(workerNode);
    await expect(workerNode).toHaveAttribute('aria-selected', 'true');
    await expectUnclippedNodes('点击智能体查看配置后，两个节点均完整可见');
    const prompt = settings.getByLabel('任务提示词', { exact: true });
    await expect(prompt).toHaveValue(oldTask);
    await win.screenshot({ path: info.outputPath('workflow-node-structure-dark.png'), animations: 'disabled' });
    await prompt.fill(task);
    await win.keyboard.press('Escape');
    await expect(config).toBeHidden();
    await clickCanvasNode(workerNode);
    await expect(prompt).toHaveValue(task);
    const routing = settings.getByRole('combobox', { name: 'Worker 路由', exact: true });
    await expect(routing.locator('option[value="exact"]')).toBeEnabled();
    await routing.selectOption('exact');
    const picker = win.getByRole('dialog', { name: '选择 Harness 和模型', exact: true });
    await picker.getByRole('tab', { name: 'Muster Core', exact: true }).click();
    await picker.getByRole('option', { name: 'Fixture model', exact: true }).click();
    await win.screenshot({ path: info.outputPath('workflow-node-harness-picker-dark.png'), animations: 'disabled' });
    await picker.getByRole('button', { name: '确认配置', exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(routing).toHaveValue('exact');
    await editObject.selectOption('role:auditor');
    await settings.getByLabel('角色职责', { exact: true }).fill(responsibility);
    await clickCanvasNode(gateNode);
    await settings.getByLabel('审批问题', { exact: true }).fill(editedQuestion);
    await page.getByRole('button', { name: '保存全部', exact: true }).click();
    await expect(page.getByText('已修改，待确认', { exact: true })).toBeVisible();

    const saved = JSON.parse(fs.readFileSync(graphPath, 'utf8')) as WorkflowGraphDefinition;
    const savedRoute = saved.nodes[1].routing;
    expect(savedRoute).toMatchObject({ target: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui',
      model: { providerId: 'fixture', modelId: 'fixture-model' } } });
    const savedApproval = { ...definition.nodes[0], config: { ...definition.nodes[0].config, question: editedQuestion } };
    expect(saved).toEqual({ ...definition, nodes: [savedApproval, { ...definition.nodes[1], task, routing: savedRoute }],
      roles: [{ ...definition.roles![0], responsibility }] });
    const nextFingerprint = (await readDefinition())?.definition?.fingerprint;
    if (!nextFingerprint) throw new Error('The saved workflow must have a fingerprint');
    expect(nextFingerprint).not.toBe(fingerprint);
    await editObject.selectOption('role:auditor');
    await expect(settings.getByLabel('角色职责', { exact: true })).toHaveValue(responsibility);
    await clickCanvasNode(workerNode);
    await expect(prompt).toHaveValue(task);
    await expect(routing).toHaveValue('exact');
    await expect(settings.getByText(/fixture-model/)).toBeVisible();
    await prompt.scrollIntoViewIfNeeded();
    await win.screenshot({ path: info.outputPath('workflow-node-prompt-dark.png'), animations: 'disabled' });
    await win.evaluate(() => window.api.themes.activate('light'));
    await expect.poll(() => win.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(640, 640);
      win.setSize(840, 760);
    });
    await expect.poll(() => page.evaluate(element => element.clientWidth < 720 && element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expect(workerNode).toBeInViewport({ ratio: .99 });
    await expectUnclippedNodes('窄窗切换浅色主题后，两个节点均完整可见');
    await expectConfigurationOverCanvas(canvas, config);
    await win.screenshot({ path: info.outputPath('workflow-node-structure-light-narrow.png'), animations: 'disabled' });
    await prompt.scrollIntoViewIfNeeded();
    await win.screenshot({ path: info.outputPath('workflow-node-prompt-light-narrow.png'), animations: 'disabled' });

    await config.getByRole('button', { name: '关闭配置' }).click();
    await expect(config).toBeHidden();
    await page.getByRole('button', { name: '信任', exact: true }).click();
    const trustReview = win.getByRole('dialog', { name: '信任工作流版本' });
    await expect(trustReview).toContainText(nextFingerprint);
    await trustReview.getByRole('button', { name: '确认信任', exact: true }).click();
    await expect(page.getByText('已信任', { exact: true })).toBeVisible();
    await startAtApproval(editedQuestion);
    const runs = (await readDefinition())?.runs ?? [];
    expect(runs).toHaveLength(2);
    const newRunId = runs.find(item => item.runId !== oldRunId)!.runId;
    expect((await readRun(oldRunId!))?.run).toMatchObject({ graphVersionId: fingerprint, graph: { definition } });
    expect((await readRun(newRunId))?.run).toMatchObject({ graphVersionId: nextFingerprint, graph: { definition: saved } });

    // Both instances wait before their Worker node so the test never requests model generation.
    await win.evaluate(({ ws, ids }) => Promise.all(ids.map(id => window.api.workflow.graphControl(ws, id, 'cancel'))),
      { ws: workspaceId, ids: [oldRunId!, newRunId] });
  } finally {
    await app.evaluate(({ app: owner }) => owner.exit()).catch(() => {});
    await app.close().catch(() => {});
  }
});

test('真实 Worker 工具提交并读取节点产物，等待提交者正常结束后放行下游', async ({}, info) => {
  const workspaceId = 'workflow-artifact-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  const profile = path.join(info.outputDir, 'home');
  const roaming = path.join(profile, 'AppData', 'Roaming');
  const local = path.join(profile, 'AppData', 'Local');
  const producerMarker = 'workflow-submit-producer-task';
  const consumerMarker = 'workflow-submit-consumer-task';
  const submittedResult = { verdict: 'proceed', evidence: 'submitted-only-evidence' };
  const submitTool = 'host_workflow_submitOutput';
  const readTool = 'host_workflow_readOutput';
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'explicit-output-fixture', name: '显式产物交付', architecture: 'graph',
    nodes: [
      { id: 'producer', name: '产出候选报告', type: 'agent', task: producerMarker, isolate: false },
      { id: 'consumer', name: '复核候选报告', type: 'agent', task: consumerMarker, isolate: false },
    ],
    edges: [{ from: 'producer', to: 'consumer', condition: { path: 'verdict', equals: 'proceed' } }],
    budget: { maxNodes: 2, maxConcurrency: 1, maxDurationMs: 90_000, maxExpansions: 0 },
  };
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  const graphPath = path.join(root, '.muster', 'workflows', definition.id, 'graph.json');
  for (const dir of [path.dirname(graphPath), userData, roaming, local, path.join(profile, 'Documents'), path.join(profile, 'Desktop')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(graphPath, JSON.stringify(definition));

  let releaseProducer!: () => void;
  const producerMayFinish = new Promise<void>(resolve => { releaseProducer = resolve; });
  const fixtures = { producerReceipt: '', consumerReceipt: '', readResult: '', initialConsumerTask: '', errors: [] as string[] };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', data => { body += data; });
    req.on('end', () => void (async () => {
      const request = JSON.parse(body) as { messages?: WorkflowModelMessage[]; tools?: { function?: { name?: string } }[] };
      const last = request.messages?.at(-1);
      const text = workflowModelText(last?.content);
      const advertised = request.tools?.flatMap(tool => tool.function?.name ? [tool.function.name] : []) ?? [];
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'workflow-output', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      const reply = (content: string) => { chunk({ role: 'assistant', content }); chunk({}, 'stop'); };
      const call = (id: string, name: string, args: Record<string, unknown>) => {
        if (!advertised.includes(name)) {
          fixtures.errors.push(`Missing ${name}: ${advertised.join(', ')}`);
          reply('宿主工具未就绪');
          return;
        }
        chunk({ role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
        chunk({}, 'tool_calls');
      };
      if (last?.role === 'tool' && last.tool_call_id === 'fixture-producer-submit') {
        fixtures.producerReceipt = text;
        await producerMayFinish;
        reply('{"verdict":"decoy-only-final-reply"}');
      } else if (last?.role === 'tool' && last.tool_call_id === 'fixture-consumer-read') {
        fixtures.readResult = text;
        call('fixture-consumer-submit', submitTool, { output: { confirmed: text.includes(submittedResult.evidence) } });
      } else if (last?.role === 'tool' && last.tool_call_id === 'fixture-consumer-submit') {
        fixtures.consumerReceipt = text;
        reply('评审完毕');
      } else if (last?.role === 'user' && text.includes(producerMarker)) {
        call('fixture-producer-submit', submitTool, { output: submittedResult, summary: '候选报告已登记' });
      } else if (last?.role === 'user' && text.includes(consumerMarker)) {
        fixtures.initialConsumerTask = text;
        call('fixture-consumer-read', readTool, { nodeId: 'producer' });
      } else {
        reply('就绪');
      }
      res.end('data: [DONE]\n\n');
    })().catch(error => { fixtures.errors.push(String(error)); res.destroy(); }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const llm = { ...fixtureLlm, providers: fixtureLlm.providers.map(provider => ({ ...provider, baseUrl: `http://127.0.0.1:${port}/v1` })) };
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', defaultRuntime: 'pi', defaultCwd: root, activeWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: '隔离产物交付测试', path: root }], llm,
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
  }));
  let app: ElectronApplication | undefined;
  try {
    app = await _electron.launch({
      executablePath: electronExecutable,
      args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
      env: { ...launchEnv('workflow-artifact'), USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local,
        XDG_CONFIG_HOME: path.join(profile, '.config'), XDG_DATA_HOME: path.join(profile, '.local', 'share'),
        XDG_CACHE_HOME: path.join(profile, '.cache') },
    });
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    await win.getByRole('region', { name: '工作流', exact: true }).getByRole('button', { name: /显式产物交付/ }).click();
    await win.getByTestId('workflow-definition-workspace').getByRole('button', { name: '启动运行', exact: true }).click();
    await win.getByRole('dialog', { name: '启动运行' }).getByRole('button', { name: '确认启动' }).click();
    const run = win.getByTestId('workflow-run-workspace');
    await expect.poll(() => fixtures.errors[0] || fixtures.producerReceipt, { timeout: 12_000 }).toContain('submissionId');
    await expect(run.getByRole('tab', { name: /复核候选报告.*待执行/ })).toBeVisible();
    expect(fixtures.initialConsumerTask).toBe('');
    releaseProducer();
    await expect(run.getByRole('button', { name: /^运行详情 已完成/ })).toBeVisible({ timeout: 12_000 });
    const report = run.getByRole('region', { name: '执行记录' });
    await expect(report.getByText(/decoy-only-final-reply/)).toBeVisible();
    expect(fixtures.errors).toEqual([]);
    expect(fixtures.initialConsumerTask).toContain('候选报告已登记');
    expect(fixtures.initialConsumerTask).not.toContain(submittedResult.evidence);
    expect(fixtures.readResult).toContain(submittedResult.evidence);
    expect(fixtures.consumerReceipt).toContain('submissionId');
    await run.getByRole('tab', { name: /产出候选报告/ }).click();
    const card = run.getByRole('tabpanel', { name: '节点详情' });
    await expect(card.getByRole('region', { name: '节点产物' })).toContainText(submittedResult.evidence);
    await expect(card).not.toContainText('decoy-only-final-reply');
  } finally {
    releaseProducer();
    if (app) {
      await app.evaluate(({ app }) => app.exit()).catch(() => {});
      await app.close().catch(() => {});
    }
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('连续两次定时触发复用同一个 Worker，会话重开后仍带着上一轮上下文', async ({}, info) => {
  const workspaceId = 'workflow-schedule-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox', 'userData');
  const profile = path.join(info.outputDir, 'home');
  const roaming = path.join(profile, 'AppData', 'Roaming');
  const local = path.join(profile, 'AppData', 'Local');
  const marker = 'scheduled-agent-context-task';
  const priorContext = '上一次执行保留的唯一事实 8783。';
  const submitName = 'host_workflow_submitOutput';
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'scheduled-context', name: '继续上次定时会话', architecture: 'single',
    nodes: [{ id: 'worker', name: '定时对账', type: 'agent', task: marker, isolate: false }], edges: [],
    triggers: { schedule: 'every 5m', scheduleSessionMode: 'reuse' },
    budget: { maxNodes: 1, maxConcurrency: 1, maxDurationMs: 90_000, maxExpansions: 0 }
  };
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  const graphPath = path.join(root, '.muster', 'workflows', definition.id, 'graph.json');
  const triggerPath = path.join(root, '.muster', 'scheduler', 'workflow-triggers.json');
  for (const dir of [path.dirname(graphPath), path.dirname(triggerPath), userData, roaming, local, path.join(profile, 'Desktop'), path.join(profile, 'Documents')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(graphPath, JSON.stringify(definition));
  let tick = 1;
  const seen: { tick: number; hasPriorContext: boolean }[] = [];
  const errors: string[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const { messages = [], tools = [] } = JSON.parse(body) as { messages?: WorkflowModelMessage[]; tools?: { function?: { name?: string } }[] };
        const last = messages.at(-1);
        const text = workflowModelText(last?.content);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const chunk = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'schedule-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
        if (last?.role === 'user' && text.includes(marker)) {
          const hasPriorContext = messages.some(message => message.role === 'assistant' && workflowModelText(message.content).includes(priorContext));
          seen.push({ tick, hasPriorContext });
          if (!tools.some(tool => tool.function?.name === submitName)) errors.push('Missing submit tool for scheduled Worker');
          chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `scheduled-submit-${tick}`, type: 'function', function: {
            name: submitName, arguments: JSON.stringify({ output: { tick, hasPriorContext } })
          } }] });
          chunk({}, 'tool_calls');
        } else {
          const submitted = last?.role === 'tool' && last.tool_call_id === `scheduled-submit-${tick}`;
          if (submitted && !text.includes('submissionId')) errors.push(text);
          chunk({ role: 'assistant', content: submitted && tick === 1 ? priorContext : '定时工作完毕。' });
          chunk({}, 'stop');
        }
        res.end('data: [DONE]\n\n');
      } catch (error) { errors.push(String(error)); res.destroy(); }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const llm = { ...fixtureLlm, providers: fixtureLlm.providers.map(provider => ({ ...provider, baseUrl: `http://127.0.0.1:${port}/v1` })) };
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', defaultRuntime: 'pi', defaultCwd: root, activeWorkspaceId: workspaceId,
    workspaces: [{ id: workspaceId, name: '隔离定时测试', path: root }], llm,
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] },
  }));
  let app: ElectronApplication | undefined;
  const close = async () => { if (app) { await app.close(); app = undefined; } };
  try {
    const runIds: string[] = [], sessionIds: string[] = [];
    for (const round of [1, 2]) {
      tick = round;
      const triggerState = fs.existsSync(triggerPath) ? JSON.parse(fs.readFileSync(triggerPath, 'utf8')) : {};
      const dueAt = Date.now() - 6 * 60_000;
      triggerState[definition.id] = { ...triggerState[definition.id], anchorAt: dueAt, lastFiredAt: dueAt, anchorFingerprint: fingerprint };
      fs.writeFileSync(triggerPath, JSON.stringify(triggerState));
      app = await _electron.launch({
        executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
        env: { ...launchEnv('workflow-schedule-context'), USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local,
          XDG_CONFIG_HOME: path.join(profile, '.config'), XDG_DATA_HOME: path.join(profile, '.local', 'share'),
          XDG_CACHE_HOME: path.join(profile, '.cache') }
      });
      const win = await app.firstWindow();
      await win.locator('.app-shell').waitFor();
      const navigation = () => win.evaluate(ws => window.api.workflow.navigation(ws), workspaceId);
      await expect.poll(async () => (await navigation()).runs.filter(run => run.trigger === 'schedule' && run.status === 'completed').length,
        { timeout: 20_000, message: `定时执行 ${round}` }).toBe(round);
      const nav = await navigation();
      const current = nav.runs.find(run => run.trigger === 'schedule')!;
      const result = await readWorkflowRun(win, workspaceId, current.runId);
      expect(result?.run.graph?.nodes.worker.output).toEqual({ tick: round, hasPriorContext: round === 2 });
      const sessionId = result?.run.sessions?.at(0);
      expect(sessionId).toBeTruthy();
      expect(nav.sessionOwners[sessionId!]).toBe(current.runId);
      runIds.push(current.runId);
      sessionIds.push(sessionId!);
      if (round === 2) {
        const first = await readWorkflowRun(win, workspaceId, runIds[0]);
        const firstTurn = Object.values(first?.run.report?.turns ?? {}).flat()[0];
        const secondTurn = Object.values(result?.run.report?.turns ?? {}).flat()[0];
        expect(firstTurn?.sessionId).toBe(sessionId);
        expect(secondTurn?.sessionId).toBe(sessionId);
        expect(firstTurn?.messageId).toBeTruthy();
        expect(secondTurn?.messageId).not.toBe(firstTurn?.messageId);
      }
      await close();
    }
    expect(errors).toEqual([]);
    expect(seen).toEqual([{ tick: 1, hasPriorContext: false }, { tick: 2, hasPriorContext: true }]);
    expect(new Set(runIds).size).toBe(2);
    expect(new Set(sessionIds).size).toBe(1);
  } finally {
    await close().catch(() => {});
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('十一节点分支图的布局、右侧配置及草稿版本选择', async ({}, info) => {
  const workspaceId = 'workflow-layout-fixture';
  const root = path.join(info.outputDir, 'workspace');
  const userData = path.join(info.outputDir, '.dev-sandbox/userData');
  const command = (id: string, name: string) => ({ id, name, type: 'command' as const, config: { command: 'node', args: ['--version'] } });
  const condition = (id: string, name: string) => ({ id, name, type: 'condition' as const, config: { predicate: { path: 'input.mode', equals: 'fast' } } });
  const definition: WorkflowGraphDefinition = {
    version: 'graph.v1', id: 'test-score-branches', name: '测试 01 · 算分与双路径汇合', architecture: 'graph',
    inputs: [{ name: 'mode', type: 'string', default: 'standard' }],
    nodes: [
      command('sum', '计算 4 + 6'), condition('total', '核对总分为 10'), command('count', '数出 2 个加数'),
      command('mark', '生成批次标记'), condition('check', '核对加数数量'),
      { id: 'ready', type: 'join', name: '等待三路检查', config: { policy: 'all-success' } },
      condition('choose', '判断是否走快速路径'), command('standard', '标准路径登记'), command('fast', '快速路径登记'),
      condition('review', '标准路径复核'), { id: 'done', type: 'join', name: '汇合已选路径', config: { policy: 'all-settled' } }
    ],
    edges: [
      ...[['sum', 'total'], ['sum', 'count'], ['sum', 'mark'], ['count', 'check'], ['total', 'ready'], ['check', 'ready'],
        ['mark', 'ready'], ['ready', 'choose'], ['standard', 'review'], ['review', 'done'], ['fast', 'done']].map(([from, to]) => ({ from, to })),
      { from: 'choose', to: 'standard', condition: { path: 'matched', equals: false } },
      { from: 'choose', to: 'fast', condition: { path: 'matched', equals: true } }
    ],
    budget: { maxNodes: 11, maxConcurrency: 3, maxDurationMs: 30000, maxExpansions: 0 }
  };
  const dir = path.join(root, '.muster', 'workflows', definition.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(definition));
  const fingerprint = createHash('sha256').update('graph.v1').update('\0').update(stableStringify(definition)).digest('hex').slice(0, 16);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark', activeWorkspaceId: workspaceId, defaultCwd: root,
    workspaces: [{ id: workspaceId, name: '工作流布局', path: root }],
    extensionTrust: { [workspaceId]: { [`workflow:${definition.id}`]: fingerprint } },
    webAccess: { enabled: false }, mcp: { enabled: false, servers: [] }
  }));
  const app = await _electron.launch({
    executablePath: electronExecutable, args: [repoRoot, '--disable-gpu', '--in-process-gpu'], cwd: info.outputDir,
    env: launchEnv('workflow-layout')
  });
  try {
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1580, 980));
    await win.getByRole('region', { name: '工作流', exact: true }).getByRole('button', { name: /算分与双路径/ }).click();
    const page = win.getByTestId('workflow-definition-workspace');
    const nodes = page.locator('.workflow-graph-node');
    await expect(nodes).toHaveCount(11);
    const plane = page.locator('.workflow-graph-plane');
    await expect(page.getByRole('button', { name: '重置缩放' })).toHaveText('100%');
    const vertical = await plane.getAttribute('data-orientation') === 'vertical';
    if (!vertical) await page.getByRole('button', { name: '竖排' }).click();
    await expect(plane).toHaveAttribute('data-orientation', 'vertical');
    await settleLayout(plane);
    await page.screenshot({ path: info.outputPath('branch-definition.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '手动触发' }).click();
    const settings = page.getByRole('dialog', { name: '工作流设置' });
    await settings.getByRole('button', { name: '每周' }).click();
    await settings.getByText('周一', { exact: true }).click();
    await settings.getByText('周五', { exact: true }).click();
    await expect(settings.getByLabel('mode', { exact: true })).toHaveValue('standard');
    await expect(page.getByText('保存全部', { exact: true })).toBeInViewport();
    await settleLayout(settings);
    await expect.poll(() => settings.locator('.workflow-schedule-weekday').evaluateAll(days =>
      new Set(days.map(day => day.getBoundingClientRect().top)).size)).toBe(1);
    await expect.poll(() => page.locator('.workflow-graph-viewport').evaluate(viewport => {
      const bounds = viewport.getBoundingClientRect();
      const right = viewport.closest('.workflow-workspace-body')!.querySelector('.workflow-side-card')!.getBoundingClientRect().left;
      return [...viewport.querySelectorAll('.workflow-graph-node')].every(element => {
        const node = element.getBoundingClientRect();
        return node.left >= bounds.left && node.right < right && node.top >= bounds.top && node.bottom <= bounds.bottom;
      });
    })).toBe(true);
    await page.screenshot({ path: info.outputPath('branch-weekly.png'), animations: 'disabled' });
    await win.keyboard.press('Escape');
    await expect(settings).toBeHidden();
    await page.getByRole('tab', { name: /判断是否走快速路径/ }).click();
    const card = page.getByRole('dialog', { name: '节点与角色' });
    await expect(card.getByText('不满足', { exact: true })).toBeVisible();
    await expect(card.getByText('input.mode = "fast"', { exact: true })).toBeVisible();
    await settleLayout(card);
    await page.screenshot({ path: info.outputPath('branch-condition.png'), animations: 'disabled' });
    await card.getByRole('button', { name: /等待三路检查/ }).click();
    await expect(card.getByText('全部成功', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: /判断是否走快速路径/ }).click();
    await expect(plane.locator('[data-edge-related]')).toHaveCount(3);
    await card.getByRole('button', { name: /快速路径登记/ }).click();
    await expect(page.getByRole('tab', { selected: true })).toContainText('快速路径登记');
    await page.getByRole('button', { name: '启动运行' }).click();
    await win.getByRole('button', { name: '使用已保存版本' }).click();
    await expect(win.getByRole('dialog', { name: '启动运行' })).toContainText('默认值 standard');
    await expect(win.getByRole('dialog', { name: '选择运行版本' })).toBeHidden();
    await win.getByRole('dialog', { name: '启动运行' }).getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('button', { name: '关闭配置' }).click();
    await page.getByRole('button', { name: '横排' }).click();
    await page.getByRole('button', { name: '适配整图' }).click();
    await expect(plane).toHaveAttribute('data-orientation', 'horizontal');
    await expect(page.getByRole('button', { name: '保存全部' })).toBeVisible();
    await page.screenshot({ path: info.outputPath('branch-horizontal.png'), animations: 'disabled' });
  } finally { await app.close(); }
});
