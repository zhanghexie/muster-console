import fs from 'node:fs';
import path from 'node:path';

/** A local Codex protocol peer. All discovery, config and turn records stay in the test directory. */
export function installCodexAppServer(cwd: string, workspace: string, userData: string, enabled = ['codex-gui', 'codex']) {
  const repoRoot = path.resolve(__dirname, '../../..');
  const codexHome = path.join(cwd, 'codex-home');
  const profile = path.join(cwd, 'profile');
  const appData = path.join(profile, 'AppData', 'Roaming');
  const localAppData = path.join(profile, 'AppData', 'Local');
  const bin = process.platform === 'darwin'
    ? path.join(profile, 'Applications', 'ChatGPT.app', 'Contents', 'Resources', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS')
    : process.platform === 'win32' ? path.join(localAppData, 'OpenAI', 'Codex', 'bin', 'abcde1234567890f')
      : path.join(profile, '.local', 'bin');
  for (const dir of [workspace, userData, bin, codexHome, appData, localAppData,
    path.join(profile, 'Documents'), path.join(profile, 'Desktop')]) fs.mkdirSync(dir, { recursive: true });
  const executable = path.join(bin, process.platform === 'win32' ? 'codex.exe' : 'codex');
  fs.copyFileSync(process.execPath, executable); fs.chmodSync(executable, 0o755);
  const discoveryLedger = path.join(cwd, 'discovery.log');
  const degradedCatalog = path.join(workspace, 'degraded-model-catalog');
  fs.writeFileSync(path.join(workspace, 'app-server'), String.raw`
const fs = require('node:fs');
const rl = require('node:readline').createInterface({ input: process.stdin });
let threadId = 'fixture-thread';
const defaultModel = 'cli-default';
let resumed = false;
let schedulerPermissions;
let tools = {};
let bridge;
async function callHost(name, args) {
  if (!Object.hasOwn(tools, name)) throw new Error('Missing host tool ' + name);
  const response = await fetch(bridge.MUSTER_HOST_TOOLS_URL, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: bridge.MUSTER_HOST_TOOLS_TOKEN, name, arguments: args }) });
  const result = await response.json();
  if (!response.ok || result.isError) throw new Error(name + ' failed: ' + result.text);
  return result.text;
}
rl.on('line', async line => {
  const request = JSON.parse(line);
  if (!request.id) return;
  const params = request.params ?? {};
  const reply = value => console.log(JSON.stringify({ id: request.id, ...value }));
  if (request.method === 'initialize') {
    reply({ result: { codexHome: process.env.CODEX_HOME } });
  } else if (request.method === 'config/read') {
    reply({ result: { config: { model: defaultModel, model_reasoning_effort: 'high' } } });
  } else if (request.method === 'model/list') {
    fs.appendFileSync(process.env.TEST_CODEX_DISCOVERY_LEDGER, 'list\n');
    if (fs.existsSync('degraded-model-catalog')) {
      reply({ error: { code: -32601, message: 'Model listing unavailable' } });
      return;
    }
    const parameters = { supportedReasoningEfforts: ['low', 'medium', 'high', 'max'], defaultReasoningEffort: 'medium' };
    reply({ result: { data: [
      { model: defaultModel, displayName: 'CLI Default', isDefault: true, ...parameters },
      { model: 'chosen', displayName: 'Selected Codex', ...parameters }
    ], nextCursor: null } });
  } else if (request.method === 'permissionProfile/list') {
    reply({ result: { data: [':workspace', ':danger-full-access'].map(id => ({ id, allowed: true })), nextCursor: null } });
  } else if (request.method === 'collaborationMode/list') {
    reply({ result: { data: [], nextCursor: null } });
  } else if (request.method === 'thread/start' || request.method === 'thread/resume') {
    bridge = params.config?.['mcp_servers.muster']?.env;
    tools = Object.fromEntries((params.config?.['mcp_servers.muster']?.enabled_tools ?? []).map(name => [name, {}]));
    threadId = Object.hasOwn(tools, 'scheduler_publish') ? 'fixture-scheduler-thread' : 'fixture-thread';
    resumed = params.threadId === threadId;
    if (params.threadId && !resumed) { reply({ error: { code: -32602, message: 'Wrong fixture thread' } }); return; }
    schedulerPermissions = threadId === 'fixture-scheduler-thread'
      ? { activePermissionProfile: { id: ':workspace' }, approvalPolicy: 'on-request' } : undefined;
    reply({ result: { thread: { id: threadId }, cwd: params.cwd, model: params.model ?? defaultModel, ...schedulerPermissions } });
  } else if (request.method === 'thread/settings/update' && schedulerPermissions) {
    if (params.permissions) schedulerPermissions.activePermissionProfile = { id: params.permissions };
    if (params.approvalPolicy) schedulerPermissions.approvalPolicy = params.approvalPolicy;
    reply({ result: {} });
    console.log(JSON.stringify({ method: 'thread/settings/updated', params: { threadId, threadSettings: schedulerPermissions } }));
  } else if (request.method === 'mcpServerStatus/list') {
    reply({ result: { data: [{ name: 'muster', runtimeStatus: 'connected', tools }] } });
  } else if (request.method === 'turn/start') {
    const model = params.model ?? defaultModel;
    fs.appendFileSync(process.env.TEST_CODEX_MODEL_LEDGER, JSON.stringify({ model, resume: resumed, threadId,
      effort: params.effort ?? null, explicitModel: params.model ?? null, cwd: params.cwd ?? process.cwd(),
      permissions: schedulerPermissions,
      text: params.input?.find(item => item.type === 'text')?.text }) + '\n');
    const turnId = 'fixture-turn';
    reply({ result: { turn: { id: turnId } } });
    for (const item of JSON.parse(process.env.TEST_CODEX_TURN_ITEMS ?? '[]')) {
      for (const method of ['item/started', 'item/completed']) {
        console.log(JSON.stringify({ method, params: { threadId, turnId, item } }));
      }
    }
    let answer = 'model:' + model;
    if (params.input?.some(item => item.text?.includes('Delegate to the Flash fixture.'))) {
      try {
        const models = await callHost('host_workers_options', { mode: 'models', harnessId: 'muster-core',
          surface: 'gui', providerId: 'local', modelId: 'deepseek-flash' });
        const targetRef = models.match(/wr1\.[A-Za-z0-9_-]{32}/)?.[0];
        if (!targetRef) throw new Error('Missing Flash reference: ' + models);
        await callHost('host_sessions_create', { asSubagent: true, target: { targetRef }, isolation: 'shared',
          task: 'Confirm the Flash assignment.', select: false });
        answer = 'Flash child started.';
      } catch (error) { answer = error.message; }
    }
    console.log(JSON.stringify({ method: 'item/completed', params: { threadId, turnId,
      item: { id: 'reply', type: 'agentMessage', text: answer } } }));
    console.log(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } }));
  } else {
    reply({ result: {} });
  }
});`);
  const ledger = path.join(cwd, 'models.jsonl');
  const registry = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/main/runtime/builtins/registry.json'), 'utf8'));
  for (const entry of registry.runtimes) {
    entry.enabled = enabled.includes(entry.id);
    entry.updatedAt = 1;
  }
  fs.mkdirSync(path.join(userData, 'agent-runtimes'));
  fs.writeFileSync(path.join(userData, 'agent-runtimes/registry.json'), JSON.stringify(registry));
  const env = { ...process.env, MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(cwd), CODEX_HOME: codexHome,
    USERPROFILE: profile, APPDATA: appData, LOCALAPPDATA: localAppData, HOME: profile,
    TEST_CODEX_MODEL_LEDGER: ledger, TEST_CODEX_DISCOVERY_LEDGER: discoveryLedger } as Record<string, string>;
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  const systemPaths = process.platform === 'win32'
    ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0')]
    : ['/usr/bin', '/bin'];
  const gitName = process.platform === 'win32' ? 'git.exe' : 'git';
  const gitDirectory = (process.env.PATH ?? '').split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, '$1'))
    .find(dir => path.isAbsolute(dir) && fs.existsSync(path.join(dir, gitName)));
  if (!gitDirectory) throw new Error('Git is required for the isolated Codex child fixture');
  env.PATH = [bin, ...systemPaths, gitDirectory].join(path.delimiter);
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_WEB_PORT', 'MUSTER_NO_SANDBOX']) delete env[key];
  return { env, executable, discoveryLedger, degradedCatalog, ledger, gitDirectory, gitName };
}
