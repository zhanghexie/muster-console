const { _electron } = require('@playwright/test'),
  http = require('node:http'),
  fs = require('node:fs'),
  path = require('node:path'),
  events = require('node:events'),
  assert = require('node:assert/strict');
const [, , lang, group, studio] = process.argv;
assert.ok(['zh', 'en'].includes(lang) && process.platform === 'darwin');
const repo = process.cwd();
const root = path.join(repo, '.tmp', 'muster-promo');
assert.ok(
  studio && fs.realpathSync(studio).startsWith(root + path.sep),
  'Use promo.mjs shoot with a new scratch directory'
);
const zh = lang === 'zh',
  t = (a, b) => (zh ? a : b);
const name = t('音乐节排期', 'Festival schedule'),
  project = path.join(studio, 'project', 'afterglow'),
  base = path.join(studio, 'demo');
fs.mkdirSync(project, { recursive: true });
fs.mkdirSync(base, { recursive: true });
fs.copyFileSync('apps/website/example/index.html', project + '/index.html');
require('./project.cjs')(project, zh);
const scene = 'Afterglow' + Date.now().toString(36);
let app,
  page,
  workspaceId,
  workers = [],
  actions = [],
  n = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = http.createServer(async (req, res) => {
  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'text/html;charset=utf-8' });
    res.end(fs.existsSync(project + '/index.html') ? fs.readFileSync(project + '/index.html') : '');
    return;
  }
  let buffer = '';
  for await (const block of req) buffer += block;
  const payload = JSON.parse(buffer);
  const emit = (delta, finish_reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'turn' + n,
          model: 'festival',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n'
    );
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  emit({ role: 'assistant' });
  const action =
    global.demoReply?.(payload) ??
    (payload.tools?.some((t) => t.function.name === 'memory_candidates')
      ? require('../festival-model.cjs')(payload)
      : actions.shift() || '✓');
  n++;
  console.log('request', n, typeof action);
  if (action.delay) await sleep(action.delay);
  if (action.intro) {
    emit({ content: action.intro });
    await sleep(770);
  }
  if (action.lines) {
    for (const line of action.lines) {
      emit({ content: line });
      await sleep(action.pace || 100);
    }
    emit({}, 'stop');
    res.end('data: [DONE]\n\n');
    return;
  }
  if (typeof action === 'string') {
    emit({ content: action });
    emit({}, 'stop');
  } else {
    emit({
      tool_calls: [
        {
          index: 0,
          id: 'action' + n,
          type: 'function',
          function: { name: action.name, arguments: JSON.stringify(action.args) },
        },
      ],
    });
    emit({}, 'tool_calls');
  }
  res.end('data: [DONE]\n\n');
});
async function shot(label) {
  await sleep(400);
  await page.screenshot({ path: studio + '/' + lang + '-' + label + '.png' });
}
async function send(i, content, ...a) {
  actions.push(...a);
  let result = await page.evaluate(
    async ([id, text]) => (await window.api.agentSession.send(id, text)).ok,
    [workers[i], content]
  );
  assert.ok(result);
  await sleep(1300);
}
async function select(i) {
  await page.evaluate((id) => window.api.sessions.select(id), workers[i]);
  await sleep(450);
}
async function resize(w, h) {
  return app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const b =
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('index.html')) ||
        BrowserWindow.getAllWindows()[0];
      b.setContentSize(w, h);
      return b.getContentSize();
    },
    [w, h]
  );
}
async function quit(code) {
  await global.finish?.();
  await app?.close();
  server.close();
  process.exit(code);
}
(async () => {
  server.listen(0, '127.0.0.1');
  await events.once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(?:MUSTER_|ELECTRON_|.*API_KEY)/.test(k)) delete env[k];
  if (['cli', 'recall'].includes(group)) {
    fs.accessSync(path.join(__dirname, 'bin', 'claude'), fs.constants.X_OK);
    env.PATH = __dirname + '/bin:' + env.PATH;
  }
  const web = group === 'web',
    cwd = web ? path.dirname(project) : repo;
  if (web) {
    const home = path.join(cwd, 'user');
    fs.mkdirSync(home);
    Object.assign(env, {
      MUSTER_SANDBOX: '1',
      MUSTER_INSTANCE_ID: 'festival-' + scene,
      MUSTER_WEB_PORT: '0',
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      CODEX_HOME: home + '/.codex',
      CLAUDE_CONFIG_DIR: home + '/.claude',
      PI_CODING_AGENT_DIR: home + '/.pi/agent',
    });
  }
  const mode = web ? [] : ['--demo-build', '--demo-base', base, '--scene', scene];
  app = await _electron.launch({
    executablePath: require('electron'),
    args: [repo, ...mode, '--use-mock-keychain', '--lang=' + t('zh-CN', 'en-US')],
    cwd,
    env,
  });
  if (web) assert.ok(await app.evaluate(({ app }, dir) => app.getPath('userData').includes(dir), cwd));
  page = await app.firstWindow();
  page.setDefaultTimeout(7000);
  let uiError;
  page.on('pageerror', (e) => {
    uiError = e;
    console.error(e.message.slice(0, 140));
  });
  await page.locator('.app-shell').waitFor({ timeout: 30000 });
  const openedProject = await page.evaluate(
    async ({ name, project, url, locale }) => {
      const api = window.api;
      const baseUrl = url + '/v1';
      await api.config.update({
        locale,
        defaultRuntime: 'pi',
        themeId: 'dark',
        openai: { baseUrl, apiKey: 'offline-illustration', model: 'festival' },
        llm: {
          activeProviderId: 'festival-local',
          activeModelId: 'festival',
          providers: [
            {
              id: 'festival-local',
              name: 'Afterglow',
              enabled: true,
              api: 'openai-completions',
              baseUrl,
              apiKey: 'offline-illustration',
              models: [{ id: 'festival', name: 'Sandbox' }],
            },
          ],
        },
        mcp: { enabled: false, servers: [] },
        webAccess: { enabled: false },
      });
      const w = await api.workspaces.open({
        name,
        roots: [{ id: 'app', path: project }],
        defaultRootId: 'app',
        controlRootId: 'app',
      });
      if (!w.ok) throw Error('No project');
      await api.themes.activate('dark');
      return w.activeWorkspaceId;
    },
    { name, project, url, locale: t('zh-CN', 'en') }
  );
  workspaceId = openedProject;
  await resize(1440, 864);
  await sleep(600);

  await page.keyboard.press('Escape');
  await sleep(350);

  console.log(
    'ready',
    lang,
    url,
    await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio, document.hasFocus()])
  );

  // Only trusted scene modules shipped alongside this runner are loaded.
  // Each take has its own short-lived process and a single demo workspace set.
  const { groups } = await import('../../scripts/scenes.mjs');
  assert.ok(Object.hasOwn(groups, group));
  Object.assign(global, {
    app,
    page,
    studio,
    fs,
    path,
    events,
    assert,
    repo,
    project,
    workspaceId,
    lang,
    zh,
    t,
    name,
    url,
    workers,
    actions,
    sleep,
    shot,
    send,
    select,
    resize,
  });
  for (const library of ['cameras', 'sequence', 'parallel', 'features', 'more', 'tour'])
    await import('./' + library + '.mjs');
  await buildSet();
  if (web) await page.evaluate(() => window.api.browser.cdp());
  for (const step of groups[group].steps) await import('./' + step + '.mjs');
  if (uiError) throw uiError;
  await quit(0);
})().catch(async (e) => {
  console.error(e);
  await quit(1);
});
