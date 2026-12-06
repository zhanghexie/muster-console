/** Real Electron/preload/trust dialog/runtime; isolated fixtures, no model service. */
import { test, expect, _electron, type ElectronApplication } from '@playwright/test';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stableStringify } from '../../src/shared/workflow';
import { parseWorkflowGraphSnapshot, type WorkflowGraphDefinition, type WorkflowGraphSnapshot } from '../../src/shared/workflowGraph';

const repoRoot = path.resolve(__dirname, '../..');
const nodeRequire = createRequire(__filename);

test('cancel during child trust and reject revoked recovery through real app', async () => {
  test.setTimeout(90000);
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-e2e-'));
  const workspace = path.join(cwd, 'workspace');
  const ud = path.join(cwd, '.dev-sandbox/userData');
  fs.mkdirSync(ud, { recursive: true });
  const marker = path.join(workspace, 'child-executed');
  const budget = { maxNodes: 8, maxConcurrency: 1, maxDurationMs: 3600000, maxExpansions: 0 };
  const parent: WorkflowGraphDefinition = { version: 'graph.v1', id: 'parent', name: 'parent', architecture: 'graph', budget,
    nodes: [{ id: 'approval', name: 'continue', type: 'approval', config: { question: 'continue' } },
      { id: 'child', name: 'child', type: 'workflow', config: { workflow: 'child', params: {} } }],
    edges: [{ from: 'approval', to: 'child' }] };
  const child: WorkflowGraphDefinition = { version: 'graph.v1', id: 'child', name: 'child', architecture: 'single', budget,
    nodes: [{ id: 'marker', name: 'Execution marker', type: 'command', config: { command: process.execPath,
      args: ['-e', "require('node:fs').writeFileSync('child-executed','executed')"], timeoutMs: 5000 } }], edges: [] };
  const definition = (graph: WorkflowGraphDefinition) => {
    const dir = path.join(workspace, '.muster/workflows', graph.id);
    fs.mkdirSync(dir, {recursive:true});
    fs.writeFileSync(path.join(dir,'graph.json'), JSON.stringify(graph));
    return createHash('sha256').update('graph.v1').update('\0').update(stableStringify(graph)).digest('hex').slice(0,16);
  };
  const fingerprint = definition(parent);
  const childFingerprint = definition(child);
  const runFile = path.join(workspace,'.muster/scheduler/workflow-runs/wf-parent.json');
  fs.mkdirSync(path.dirname(runFile),{recursive:true});
  const seed = () => {
    const now = Date.now();
    const graph: WorkflowGraphSnapshot = { version: 'graph.v1', runId: 'wf-parent', definition: parent, revision: 0, input: {}, status: 'running',
      startedAt: now, updatedAt: now, nodes: Object.fromEntries(parent.nodes.map(node => [node.id, { id: node.id, status: 'pending', attempts: [] }])), expansions: {}, events: [] };
    expect(parseWorkflowGraphSnapshot(graph, 'wf-parent')).not.toBeNull();
    fs.writeFileSync(runFile,JSON.stringify({version:1,runId:'wf-parent',name:'parent',workspaceId:'workflow-test',depth:0,status:'running',args:{},state:{},fingerprint,maxDelegates:30,maxHours:1,startedAt:now,updatedAt:now,log:[],memo:{},delegates:0,humanWaitMs:0,resumes:0,trigger:'manual',graph}));
  };
  const configure = (trusted: boolean) => {
    fs.writeFileSync(path.join(ud,'config.json'),JSON.stringify({locale:'zh-CN',themeId:'dark',activeWorkspaceId:'workflow-test',defaultCwd:workspace,workspaces:[{id:'workflow-test',name:'Workflow test',path:workspace}],extensionTrust:trusted?{'workflow-test':{'workflow:parent':fingerprint}}:{},webAccess:{enabled:false},mcp:{enabled:false,servers:[]}}));
    fs.writeFileSync(path.join(ud,'sessions.json'),'[]');
  };
  const env = {...process.env,MUSTER_SANDBOX:'1',MUSTER_INSTANCE_ID:path.basename(cwd)} as Record<string,string>;
  for (const key of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','MUSTER_DEVTOOLS_PORT','MUSTER_WEB_PORT','MUSTER_NO_SANDBOX']) delete env[key];
  let app: ElectronApplication | undefined;
  const close = async () => {
    if (!app) return;
    const proc = app.process();
    try { await app.close(); }
    finally {
      if (proc.exitCode === null && proc.pid) {
        if (process.platform === 'win32') {
          try { execFileSync('taskkill',['/PID',String(proc.pid),'/T','/F'],{stdio:'ignore',windowsHide:true}); } catch { /* already exited */ }
        } else proc.kill();
      }
      app = undefined;
    }
  };
  const launch = async () => {
    app = await _electron.launch({executablePath:nodeRequire('electron'),args:[repoRoot,'--disable-gpu','--in-process-gpu'],cwd,env,timeout:30000});
    const win = await app.firstWindow();
    await win.locator('.app-shell').waitFor({timeout:30000});
    return win;
  };
  try {
    configure(true);
    seed();
    const win = await launch();
    const dialog = win.locator('.confirm-modal');
    const manualStart = win.evaluate(fingerprint => window.api.workflow.start('workflow-test', 'child', {}, fingerprint), childFingerprint);
    await expect(dialog).toContainText('首次运行工作流：child');
    await expect(dialog).toContainText(childFingerprint);
    expect(fs.existsSync(marker)).toBe(false);
    await dialog.locator('.modal-actions .btn:not(.danger)').first().click();
    expect(await manualStart).toBeNull();
    await dialog.waitFor({state:'hidden'});
    await expect.poll(async () => (await win.evaluate(() => window.api.workflow.overview('workflow-test'))).active[0]?.pendingAsk?.question).toBe('continue');
    const overview = await win.evaluate(() => window.api.workflow.overview('workflow-test'));
    await win.evaluate(async askId => window.api.workflow.answer('workflow-test','wf-parent',askId,'批准'),overview.active[0].pendingAsk!.askId);
    await expect(dialog).toContainText('首次运行工作流：child');
    await win.evaluate(() => window.api.workflow.graphControl('workflow-test','wf-parent','cancel'));
    // Parent cancellation aborts the pending child trust gate; no stale approval is actionable.
    await dialog.waitFor({state:'hidden'});
    await expect.poll(async () => (await win.evaluate(() => window.api.workflow.overview('workflow-test'))).recent.find(r=>r.runId==='wf-parent')?.status).toBe('cancelled');
    await close(); // complete any pending callbacks before inspecting durable state
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.readdirSync(path.dirname(runFile)).filter(n=>n.endsWith('.json'))).toEqual(['wf-parent.json']);
    const cancelledRecord = JSON.parse(fs.readFileSync(runFile,'utf8'));
    expect(cancelledRecord.status).toBe('cancelled');
    expect(cancelledRecord.graph.status).toBe('cancelled');
    expect(cancelledRecord.graph.nodes.approval.status).toBe('succeeded');

    configure(false);
    seed();
    const restarted = await launch();
    await expect.poll(async () => (await restarted.evaluate(() => window.api.workflow.overview('workflow-test'))).recent[0]?.status).toBe('interrupted');
    expect((await restarted.evaluate(() => window.api.workflow.overview('workflow-test'))).recent[0].error).toContain('已撤销信任');
    expect(fs.existsSync(marker)).toBe(false);
    await expect(restarted.locator('.confirm-modal')).toHaveCount(0);
  } finally {
    await close();
    fs.rmSync(cwd,{recursive:true,force:true});
  }
});
