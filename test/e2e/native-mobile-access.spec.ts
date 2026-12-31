import { _electron, expect, test } from '@playwright/test';
import { createHmac, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { RTCPeerConnection } from 'werift';
import sharp from 'sharp';
import {
  answerProofInput, MOBILE_CHANNEL_LABEL, MOBILE_CONNECT_PATH, MOBILE_PROTOCOL_VERSION, MOBILE_REVOCATION_CHALLENGE_BYTES, offerProofInput,
  revocationAnswerProofInput, revocationChallengeInput, revocationKeyInput, revokedMobileSdp,
  type MobileAction, type MobileConnectAnswer, type MobileConnectOffer, type MobilePayload, type MobileResponse
} from '../../packages/mobile-protocol';
import { formatMobileInvite, MOBILE_SNAPSHOT_REVISION, MOBILE_THREAD_REVISION, MobileFrameReader, ownObject, packMobileFrames, parseMobileInvite, parseMobilePairingCode, parseMobileSignalRoutes, type MobileSignalRoutes } from '../../packages/mobile-protocol/wire';
import { installCodexAppServer } from './fixtures/codex-app-server';
import { defaultRootFor } from '../../src/shared/workspaceRoots';
import { guiMessageText } from '../../src/shared/guiWorker';
import { OFFICIAL_MOBILE_RENDEZVOUS_ORIGIN } from '../../src/main/mobileRemote/rendezvousSettings';

async function launchGateway({ corruptPairing = false, modelBaseUrl, rendezvous, officialOrigin, packagedExecutable, testCipher = false, withCodex = false }: {
  corruptPairing?: boolean;
  withCodex?: boolean;
  modelBaseUrl?: string;
  rendezvous?: { origin: string; key: string };
  officialOrigin?: string;
  packagedExecutable?: string;
  testCipher?: boolean;
} = {}) {
  const root = path.resolve(__dirname, '../..');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'muster-native-mobile-'));
  const userData = path.join(cwd, '.dev-sandbox', 'userData');
  const profile = path.join(cwd, 'profile');
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(profile, { recursive: true });
  const workspace = path.join(cwd, 'workspace');
  const codex = withCodex ? installCodexAppServer(cwd, workspace, userData, ['pi', 'codex-gui']) : undefined;
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({
    locale: 'zh-CN', themeId: 'dark',
    ...(codex ? { defaultCwd: workspace, activeWorkspaceId: 'mobile-workspace',
      workspaces: [{ id: 'mobile-workspace', name: 'Mobile fixture', path: workspace }] }
      : { activeWorkspaceId: 'demo-playground', workspaces: [] }),
    webAccess: { enabled: true }, mcp: { enabled: false, servers: [] },
    ...(modelBaseUrl ? { llm: { activeProviderId: 'mobile-fixture', activeModelId: 'mock', providers: [{
      id: 'mobile-fixture', name: 'Mobile fixture', enabled: true, api: 'openai-completions',
      baseUrl: modelBaseUrl, apiKey: 'local-fixture', models: [
        { id: 'mock', name: 'Mock' }, { id: 'mock-vision', name: 'Mock Vision', multimodal: true }
      ]
    }] } } : {})
  }));
  if (corruptPairing) fs.writeFileSync(path.join(userData, 'mobile-remote.json'), '{"version":1,"broken":');
  const env: Record<string, string> = {
    ...(codex?.env ?? Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))),
    HOME: profile, USERPROFILE: profile, APPDATA: codex?.env.APPDATA ?? path.join(profile, 'Roaming'),
    LOCALAPPDATA: codex?.env.LOCALAPPDATA ?? path.join(profile, 'Local'), XDG_CONFIG_HOME: path.join(profile, 'config'),
    MUSTER_SANDBOX: '1', MUSTER_INSTANCE_ID: path.basename(cwd),
    MUSTER_WEB: '1', MUSTER_WEB_HOST: '127.0.0.1', MUSTER_WEB_PORT: '0'
  };
  // This prebuilt app's parent is Playwright. Dev-server shutdown would kill it on restart.
  for (const key of ['ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'NODE_ENV_ELECTRON_VITE', 'MUSTER_NO_SANDBOX',
    'MUSTER_DEV_MOBILE_WS', 'MUSTER_DEVTOOLS_PORT', 'MUSTER_MOBILE_RENDEZVOUS_URL',
    'MUSTER_MOBILE_RENDEZVOUS_KEY', 'MUSTER_MOBILE_STUN_URLS', 'MUSTER_MOBILE_DEV_OFFICIAL_ORIGIN']) delete env[key];
  if (officialOrigin) env.MUSTER_MOBILE_DEV_OFFICIAL_ORIGIN = officialOrigin;
  if (packagedExecutable) {
    delete env.MUSTER_SANDBOX;
    env.MUSTER_PACKAGED_SMOKE = '1';
    env.MUSTER_PACKAGED_USER_DATA = userData;
  }
  if (rendezvous) {
    env.MUSTER_MOBILE_RENDEZVOUS_URL = rendezvous.origin;
    env.MUSTER_MOBILE_RENDEZVOUS_KEY = rendezvous.key;
  }
  try {
    let entry = root;
    if (testCipher) {
      entry = path.join(cwd, 'bootstrap.cjs');
      fs.writeFileSync(entry, `
const { app, safeStorage } = require('electron');
app.setPath('userData', ${JSON.stringify(userData)});
app.setAppPath(${JSON.stringify(root)});
// Only stub the OS credential cipher, before the production main can read it.
Object.assign(safeStorage, {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: text => Buffer.from(text).reverse(),
  decryptString: data => Buffer.from(data).reverse().toString(),
});
require(${JSON.stringify(path.join(root, 'out/main/index.js'))});
`);
    }
    const launch = async () => {
      const instance = await _electron.launch({
        executablePath: packagedExecutable ?? require('electron'),
        args: packagedExecutable ? ['--disable-gpu'] : [entry, '--disable-gpu'], cwd, env
      });
      await instance.evaluate(({ dialog }) => {
        const native = dialog.showMessageBox.bind(dialog) as (...args: unknown[]) => Promise<Electron.MessageBoxReturnValue>;
        dialog.showMessageBox = ((...args: unknown[]) => {
          const options = args.at(-1) as Electron.MessageBoxOptions;
          return options.message === '允许这台手机配对？'
            ? Promise.resolve({ response: options.signal?.aborted ? 0 : 1, checkboxChecked: false })
            : native(...args);
        }) as typeof dialog.showMessageBox;
      });
      return instance;
    };
    let app: Awaited<ReturnType<typeof launch>> | undefined = await launch();
    async function close() {
      const current = app;
      app = undefined;
      await current?.close();
    }
    return {
      get app() {
        if (!app) throw new Error('The isolated desktop is closed');
        return app;
      },
      userData,
      codexLedger: codex?.ledger,
      async restart() {
        await close();
        app = await launch();
        return app;
      },
      async cleanup() {
        try { await close(); }
        finally { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); }
      }
    };
  } catch (error) {
    fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    throw error;
  }
}

async function invokeViaLegacyGateway(port: number, token: string, channel: string, args: unknown[] = []): Promise<unknown> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new Error('Legacy invoke timed out'))), 5000);
    const finish = (complete: () => void) => {
      clearTimeout(timer);
      socket.close();
      complete();
    };
    socket.addEventListener('error', () => finish(() => reject(new Error('Legacy socket failed'))));
    socket.addEventListener('open', () => socket.send(JSON.stringify({ t: 'invoke', id: 1, channel, args })));
    socket.addEventListener('message', ({ data }) => {
      const frame = JSON.parse(String(data));
      if (frame.t === 'result' && frame.id === 1) finish(() => resolve(frame));
    });
  });
}

test('desktop settings show a native pairing QR and the legacy token cannot access pairing administration', async ({}, info) => {
  test.setTimeout(45_000);
  const gateway = await launchGateway();
  try {
    const page = await gateway.app.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status())).toMatchObject({ running: true, canPair: true });
    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByRole('button', { name: '远程访问', exact: true }).click();
    const pairing = settings.getByRole('region', { name: 'Muster 手机 App' });
    await expect(pairing).toBeVisible();
    const generate = pairing.getByRole('button', { name: '生成配对码', exact: true });
    await expect(generate).toHaveAttribute('aria-disabled', 'false');
    await generate.click();
    const qr = pairing.getByRole('img', { name: '手机 App 配对二维码' });
    await expect(qr).toBeVisible();
    await expect(qr).toHaveAttribute('src', /^data:image\/png;base64,/);
    const link = await pairing.getByRole('textbox', { name: '手机配对链接' }).inputValue();
    const web = await page.evaluate(() => window.api.webAccess.status());
    const endpoint = `http://127.0.0.1:${web.port}${MOBILE_CONNECT_PATH}`;
    expect(parseMobilePairingCode(link)?.endpoint).toBe(endpoint);
    expect(parseMobileInvite(link)).toBeNull();
    await pairing.getByRole('button', { name: '复制配对链接' }).click();
    await expect(pairing.getByRole('status')).toHaveText('已复制配对链接。');
    await pairing.screenshot({ path: info.outputPath('native-mobile-pairing-dark.png'), animations: 'disabled' });

    expect((await fetch(endpoint)).status).toBe(405);
    expect((await fetch(endpoint, { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await fetch(endpoint + '?token=' + web.token, { method: 'POST', body: '{}' })).status).toBe(400);
    const response = await invokeViaLegacyGateway(web.port, web.token, 'mobileRemote:createInvite');
    expect(response).toMatchObject({ ok: false });
    expect(JSON.stringify(response)).not.toContain('muster-mobile://');

    await page.evaluate(() => window.api.themes.activate('light'));
    await page.setViewportSize({ width: 800, height: 720 });
    await expect(pairing).toBeVisible();
    await pairing.screenshot({ path: info.outputPath('native-mobile-pairing-light-narrow.png'), animations: 'disabled' });
  } finally {
    await gateway.cleanup();
  }
});

test('a damaged native pairing store preserves the authenticated legacy web gateway', async () => {
  const gateway = await launchGateway({ corruptPairing: true });
  try {
    const page = await gateway.app.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.api.webAccess.status().then(value => value.running))).toBe(true);
    const mobile = await page.evaluate(() => window.api.mobileRemote.status());
    expect(mobile).toMatchObject({ running: false, canPair: false });
    expect(mobile.disabledReason).toContain('手机配对凭据无法读取');
    const web = await page.evaluate(() => window.api.webAccess.status());
    expect((await fetch(`http://127.0.0.1:${web.port}/?token=${encodeURIComponent(web.token)}`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${web.port}${MOBILE_CONNECT_PATH}`, { method: 'POST' })).status).toBe(503);
    expect(fs.readFileSync(path.join(gateway.userData, 'mobile-remote.json'), 'utf8')).toBe('{"version":1,"broken":');
  } finally {
    await gateway.cleanup();
  }
});

async function connectPhone(link: string, signalingEndpoint?: string) {
  const short = parseMobilePairingCode(link);
  const ids = short ? Buffer.from(short.pairingId, 'base64url').toString('hex') : '';
  // A reconnect link represents the phone's retained authorization, not a scan input.
  const invite = short ? {
    host: { id: ids.slice(0, 32) }, credentialId: ids.slice(32), secret: Buffer.from(short.exchangeToken, 'base64url').toString('hex'),
    endpoints: [short.endpoint], stunUrls: []
  } : parseMobileInvite(link);
  if (!invite) throw new Error('Desktop returned an invalid mobile invite');
  if (signalingEndpoint) expect(invite.endpoints).toContain(signalingEndpoint);
  const proof = (value: string) => createHmac('sha256', Buffer.from(invite.secret, 'hex')).update(value).digest('hex');
  const connection = new RTCPeerConnection({
    iceServers: [], iceUseDefaultStunServer: false, bundlePolicy: 'max-bundle', iceAdditionalHostAddresses: ['127.0.0.1']
  });
  const channel = connection.createDataChannel(MOBILE_CHANNEL_LABEL, { ordered: true });
  const reader = new MobileFrameReader();
  const responses = new Map<string, { reply: MobileResponse; bytes: number }>();
  let ready = false;
  let pairedSecret: string | undefined;
  let supportsSnapshotPages = false;
  let supportsThreadRevisions = false;
  let signalRoutes: MobileSignalRoutes | null = null;
  let seq = 0;
  let receivedBytes = 0;
  channel.onMessage.subscribe(raw => {
    if (typeof raw !== 'string') return;
    receivedBytes += Buffer.byteLength(raw);
    const frame = reader.read(raw);
    if (frame.kind === 'partial') return;
    const bytes = receivedBytes;
    receivedBytes = 0;
    if (frame.kind === 'invalid') return;
    const message = ownObject(frame.value);
    if (message?.type === 'ready') {
      ready = true;
      supportsSnapshotPages = message.snapshotPages === true;
      supportsThreadRevisions = message.threadRevisions === true;
      signalRoutes = parseMobileSignalRoutes(message.signalRoutes);
      if (typeof message.pairedSecret === 'string') pairedSecret = message.pairedSecret;
    }
    if (ready && message?.type === 'signalRoutes') signalRoutes = parseMobileSignalRoutes(message.routes) ?? signalRoutes;
    if (typeof message?.id === 'string') responses.set(message.id, { reply: frame.value as MobileResponse, bytes });
  });
  async function requestMeasured(action: MobileAction, id = `mobile-e2e-${++seq}`) {
    for (const frame of packMobileFrames({ ...action, id })) channel.send(frame);
    await expect.poll(() => responses.has(id), { timeout: 5000 }).toBe(true);
    const response = responses.get(id)!;
    responses.delete(id);
    return response;
  }
  try {
    await connection.setLocalDescription(await connection.createOffer());
    const unsigned: Omit<MobileConnectOffer, 'proof'> = {
      v: MOBILE_PROTOCOL_VERSION, hostId: invite.host.id, credentialId: invite.credentialId,
      deviceName: '隔离 WebRTC 手机', nonce: randomBytes(32).toString('hex'), sdp: connection.localDescription!.sdp
    };
    const offer = { ...unsigned, proof: proof(offerProofInput(unsigned)) };
    const endpoint = signalingEndpoint ?? invite.endpoints[0];
    const response = await fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(offer), signal: AbortSignal.timeout(endpoint.startsWith('https:') ? 20_000 : 8_000)
    });
    expect(response.status).toBe(200);
    const answer = await response.json() as MobileConnectAnswer;
    expect(answer.host.id).toBe(invite.host.id);
    expect(answer.proof === proof(answerProofInput(offer, answer))).toBe(true);
    await connection.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    await expect.poll(() => ready, { timeout: 8000 }).toBe(true);
    return {
      hostId: invite.host.id,
      credentialId: invite.credentialId,
      supportsSnapshotPages,
      supportsThreadRevisions,
      signalRoutes: () => signalRoutes,
      close: () => connection.close(),
      reconnectLink() {
        if (!pairedSecret) throw new Error('No scoped grant was issued to the isolated phone');
        return formatMobileInvite({ ...invite, ...(signalRoutes ?? {}), host: answer.host, secret: pairedSecret });
      },
      async receivedRevocation(): Promise<boolean> {
        if (!pairedSecret) throw new Error('No scoped grant was issued to the isolated phone');
        const sign = (key: string, input: string) => createHmac('sha256', Buffer.from(key, 'hex')).update(input).digest('hex');
        const revocationKey = sign(pairedSecret, revocationKeyInput(invite.host.id, invite.credentialId));
        const challenge = randomBytes(MOBILE_REVOCATION_CHALLENGE_BYTES).toString('hex');
        const proposal = { ...unsigned, nonce: challenge };
        const next = { ...proposal,
          nonce: challenge + sign(revocationKey, revocationChallengeInput(proposal, challenge)).slice(0, challenge.length) };
        const request = { ...next, proof: sign(pairedSecret, offerProofInput(next)) };
        const reply = await fetch(endpoint, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request), signal: AbortSignal.timeout(20_000)
        });
        if (reply.status !== 200) return false;
        const refusal = await reply.json() as MobileConnectAnswer;
        return refusal.host?.id === invite.host.id && refusal.sdp === revokedMobileSdp(unsigned.sdp) &&
          refusal.proof === sign(revocationKey, revocationAnswerProofInput(request, refusal));
      },
      requestMeasured,
      async request(action: MobileAction, id?: string): Promise<MobileResponse> { return (await requestMeasured(action, id)).reply; }
    };
  } catch (error) {
    await connection.close();
    throw error;
  }
}

function getPayload<T extends MobilePayload['type']>(answer: MobileResponse, type: T): Extract<MobilePayload, { type: T }> {
  expect(answer.ok).toBe(true);
  if (!answer.ok || answer.data.type !== type) throw new Error(`Unexpected mobile response for ${type}`);
  return answer.data as Extract<MobilePayload, { type: T }>;
}

function completeTurn(response: ServerResponse, text: string): void {
  completeResponse(response, { content: text }, 'stop');
}

function completeToolTurn(response: ServerResponse, id: string, name: string, args: object): void {
  completeResponse(response, { tool_calls: [{ index: 0, id, type: 'function', function: {
    name, arguments: JSON.stringify(args)
  } }] }, 'tool_calls');
}

function completeResponse(response: ServerResponse, delta: object, finish: string): void {
  const chunk = (delta: object, finish_reason: string | null) => `data: ${JSON.stringify({
    id: 'native-mobile-e2e', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }]
  })}\n\n`;
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(chunk(delta, null) + chunk({}, finish) + 'data: [DONE]\n\n');
}

test('a phone queues a busy scheduler turn and receives its literal reply after dequeue', async () => {
  const firstText = '桌面端先开始排队验收。';
  const queuedText = '/clear';
  const cancelText = '从桌面撤回这条排队消息。';
  const reply = '已按原文处理手机排队消息。';
  const held = new Map<string, ServerResponse>();
  const model = createServer((request, response) => {
    if (request.method !== 'POST') { response.end('{}'); return; }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const { messages } = JSON.parse(body) as { messages: { role: string; content?: unknown }[] };
      const latest = JSON.stringify(messages.filter(message => message.role === 'user').at(-1)?.content ?? '');
      const key = [firstText, queuedText, cancelText].find(text => latest.includes(text));
      if (key) held.set(key, response);
      else completeTurn(response, '夹具待命。');
    });
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const modelBaseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  let gateway: Awaited<ReturnType<typeof launchGateway>> | undefined;
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    gateway = await launchGateway({ modelBaseUrl });
    const page = await gateway.app.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status().then(status => status.canPair))).toBe(true);
    const { workspaceId, link } = await page.evaluate(async () => {
      const { activeWorkspaceId: workspaceId } = await window.api.workspaces.list();
      const invitation = await window.api.mobileRemote.createInvite();
      if (!workspaceId || !invitation.ok) throw new Error('Scheduler fixture or pairing unavailable');
      return { workspaceId, link: invitation.invite.link };
    });
    const client = phone = await connectPhone(link);
    const target = { kind: 'agent', id: workspaceId } as const;
    const read = async () => getPayload(await client.request({ type: 'thread', target }), 'thread');
    const send = async (text: string) => getPayload(await client.request({ type: 'send', target, text }), 'receipt');
    const start = await page.evaluate(({ firstText, workspaceId }) => window.api.chat.send(firstText, workspaceId), { firstText, workspaceId });
    expect(start.accepted).toBe(true);
    await expect.poll(() => held.has(firstText)).toBe(true);
    const active = await read();
    expect(active).toMatchObject({ turnState: 'processing', queuedCount: 0, board: { group: 'working', state: 'working' } });

    expect(await send(queuedText)).toEqual({ type: 'receipt', queued: true });
    const queued = getPayload(await client.request({ type: 'thread', target, revision: active.revision }), 'thread');
    expect(queued).toMatchObject({ turnState: 'processing', queuedCount: 1 });
    expect(queued.messages).toContainEqual(expect.objectContaining({ role: 'user', text: queuedText }));
    expect(held.has(queuedText)).toBe(false);

    expect(await send(cancelText)).toEqual({ type: 'receipt', queued: true });
    const withCancelled = await read();
    expect(withCancelled.queuedCount).toBe(2);
    const messageId = withCancelled.messages.find(message => message.text === cancelText)?.id;
    if (!messageId) throw new Error('Could not identify queued message for cancellation');
    expect(await page.evaluate(({ messageId, workspaceId }) => window.api.chat.cancelQueued(messageId, workspaceId), { messageId, workspaceId })).toBe(true);
    expect((await read()).queuedCount).toBe(1);

    completeTurn(held.get(firstText)!, '桌面消息已结束。');
    await expect.poll(() => held.has(queuedText)).toBe(true);
    expect(await read()).toMatchObject({ turnState: 'processing', queuedCount: 0 });
    completeTurn(held.get(queuedText)!, reply);
    await expect.poll(read).toMatchObject({ turnState: 'idle', queuedCount: 0, board: { group: 'done', state: 'reply' },
      messages: expect.arrayContaining([expect.objectContaining({ role: 'assistant', text: reply })]) });
    expect(held.has(cancelText)).toBe(false);
  } finally {
    await phone?.close();
    await gateway?.cleanup();
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});

async function schedulerInvite(gateway: Awaited<ReturnType<typeof launchGateway>>) {
  const page = await gateway.app.firstWindow();
  await expect(page.locator('.app-shell')).toBeVisible();
  const status = () => page.evaluate(() => window.api.mobileRemote.status());
  await expect.poll(async () => (await status()).canPair).toBe(true);
  const { ws, link } = await page.evaluate(async () => {
    const { activeWorkspaceId, workspaces } = await window.api.workspaces.list();
    const ws = workspaces.find(w => w.id === activeWorkspaceId);
    const invitation = await window.api.mobileRemote.createInvite();
    if (!ws || !invitation.ok) throw new Error('Missing test workspace or invite');
    return { ws, link: invitation.invite.link };
  });
  const scope = { workspaceId: ws.id, rootId: defaultRootFor(ws).id, rootsRevision: ws.rootsRevision ?? 0 };
  const { targetRef } = await page.evaluate(scope => window.api.workerRouting.reference({
    scope, config: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui', model: { providerId: 'mobile-fixture', modelId: 'mock' } }
  }), scope);
  return { page, ws, scope, targetRef, link, status };
}

test('closing the native phone after acceptance preserves scheduler delegation but revoking the pairing does not', async () => {
  const inputs = ['mobile-first-assignment', 'mobile-queued-assignment', 'mobile-revoked-assignment', 'mobile-revoked-queue'];
  const held = new Map<string, ServerResponse>();
  const results = new Map<string, string>();
  let desktopRuns = 0;
  const model = createServer((request, response) => {
    if (request.method !== 'POST') { response.end('{}'); return; }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const last = JSON.parse(body).messages.at(-1);
      const text = typeof last.content === 'string' ? last.content : last.content.map((p: { text?: string }) => p.text ?? '').join('');
      if (last.role === 'tool') results.set(last.tool_call_id, text);
      if (last.role === 'user' && text.includes('desktop-after-revocation')) desktopRuns++;
      const key = last.role === 'user' && inputs.find(input => text.includes(input));
      if (key && !held.has(key)) held.set(key, response);
      else completeTurn(response, '已处理。');
    });
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const modelBaseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  let gateway: Awaited<ReturnType<typeof launchGateway>> | undefined;
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    gateway = await launchGateway({ modelBaseUrl });
    const { page, ws, targetRef, link, status } = await schedulerInvite(gateway);
    const send = async (text: string) => getPayload(await phone!.request({
      type: 'send', target: { kind: 'agent', id: ws.id }, text
    }, text), 'receipt');
    const invoke = (id: string) => completeToolTurn(held.get(id)!, id, 'host_sessions_create', {
      target: { targetRef }, name: id, task: 'check-' + id.slice(7), isolation: 'shared', select: false, notifyOnCompletion: false,
      requirements: { sources: ['current'], criteria: [{ id: 'review', kind: 'review', description: '检查结果', required: true, source: 'current' }] }
    });
    const idle = () => expect.poll(() => page.evaluate(id => window.api.chat.state(id).then(s => !s.busy), ws.id)).toBe(true);
    const workers = () => page.evaluate(() => window.api.sessions.list().then(s => s.sessions));
    phone = await connectPhone(link);
    const reconnect = phone.reconnectLink();
    expect(await send(inputs[0])).toEqual({ type: 'receipt' });
    await expect.poll(() => held.has(inputs[0])).toBe(true);
    expect(await send(inputs[1])).toEqual({ type: 'receipt', queued: true });
    await phone.close();
    await expect.poll(async () => (await status()).devices[0]?.connected).toBe(false);
    for (const id of inputs.slice(0, 2)) {
      await expect.poll(() => held.has(id)).toBe(true);
      invoke(id);
      await expect.poll(() => results.has(id), { timeout: 20_000 }).toBe(true);
      const receipt = JSON.parse(results.get(id)!);
      expect(receipt, receipt.error ?? id).toMatchObject({ ok: true });
      const worker = (await workers()).find(row => row.id === receipt.result.sessionId);
      expect(worker?.workerDelivery?.origin).toMatchObject({ remote: true, remoteScope: expect.stringMatching(/^[a-f0-9]{64}$/) });
    }
    await idle();
    phone = await connectPhone(reconnect);
    expect(await send(inputs[0])).toEqual({ type: 'receipt' });
    expect(await send(inputs[2])).toEqual({ type: 'receipt' });
    await expect.poll(() => held.has(inputs[2])).toBe(true);
    expect(await send(inputs[3])).toEqual({ type: 'receipt', queued: true });
    const local = await page.evaluate(id => window.api.chat.send('desktop-after-revocation', id), ws.id);
    expect(local.accepted).toBe(true);
    expect(await page.evaluate(id => window.api.mobileRemote.revoke(id).then(r => r.ok), phone.credentialId)).toBe(true);
    invoke(inputs[2]);
    await expect.poll(() => desktopRuns).toBe(1);
    await idle();
    expect(desktopRuns).toBe(1);
    expect(held.has(inputs[3])).toBe(false);
    expect((await workers()).filter(row => inputs.includes(row.name)).map(row => row.name).sort()).toEqual(inputs.slice(0, 2));
  } finally {
    model.closeAllConnections();
    await phone?.close();
    await gateway?.cleanup();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});

for (const route of ['mail', 'waitFor'] as const) {
  test(`the original paired scheduler reviews a mobile assignment on ${route} after disconnect`, async () => {
    const held = new Map<string, ServerResponse>();
    const results = new Map<string, string>();
    const note = 'mobile-review-after-wait';
    let successorTarget: string | undefined;
    const model = createServer(async (request, response) => {
      if (request.method !== 'POST') { response.end('{}'); return; }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const { messages } = JSON.parse(Buffer.concat(chunks).toString());
      const last = messages.at(-1);
      const input = JSON.stringify(messages.slice(messages.findLastIndex((m: { role: string }) => m.role === 'assistant') + 1));
      if (last.role === 'tool') {
        results.set(last.tool_call_id, typeof last.content === 'string' ? last.content : last.content.map((p: { text?: string }) => p.text ?? '').join(''));
        if (last.tool_call_id === 'delegate' && route === 'waitFor') {
          const from = JSON.parse(results.get('delegate')!).result?.sessionId;
          completeToolTurn(response, 'arm', 'host_waitFor', { condition: { kind: 'mail', from }, note });
          return;
        }
        if (last.tool_call_id === 'review' && successorTarget) {
          completeToolTurn(response, 'successor', 'host_sessions_create', {
            target: { targetRef: successorTarget }, name: 'mobile-successor', task: 'offline-phone-codex-task',
            isolation: 'shared', select: false, notifyOnCompletion: false
          });
          return;
        }
        if (last.tool_call_id === 'finish' && route === 'waitFor') {
          completeToolTurn(response, 'reply', 'host_mail_send', { to: 'scheduler', text: 'Report is ready to review.' });
          return;
        }
      } else if (last.role === 'user') {
        if (route === 'waitFor' ? input.includes('[续接]') && input.includes(note) : input.includes('【宿主收信提醒】')) {
          held.set('review', response);
          return;
        }
        if (input.includes('finish-mobile-worker')) {
          completeToolTurn(response, 'finish', 'host_sessions_setStatus', { phase: 'done', note: 'checked' });
          return;
        }
        if (input.includes('delegate-mobile-task')) {
          held.set('delegate', response);
          return;
        }
      }
      completeTurn(response, '已处理。');
    });
    await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
    let gateway: Awaited<ReturnType<typeof launchGateway>> | undefined;
    let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
    try {
      gateway = await launchGateway({ modelBaseUrl: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
        withCodex: route === 'waitFor' });
      const { page, ws, scope, targetRef, link, status } = await schedulerInvite(gateway);
      if (route === 'waitFor') {
        const catalog = await page.evaluate(scope => window.api.agentSession.listCodexModels(scope, true), scope);
        expect(catalog).toMatchObject({ ok: true, items: expect.arrayContaining([expect.objectContaining({ id: 'chosen' })]) });
        successorTarget = (await page.evaluate(scope => window.api.workerRouting.reference({
          scope, config: { harnessId: 'codex', runtimeId: 'codex-gui', surface: 'gui',
            model: { providerId: 'codex-gui', modelId: 'chosen' } }
        }), scope)).targetRef;
      }
      const result = async (id: string) => {
        await expect.poll(() => results.has(id), { message: 'Missing tool receipt ' + id, timeout: 15_000 }).toBe(true);
        const receipt = JSON.parse(results.get(id)!);
        expect(receipt, receipt.error ?? id).toMatchObject({ ok: true });
        return receipt.result;
      };
      phone = await connectPhone(link);
      getPayload(await phone.request({ type: 'send', target: { kind: 'agent', id: ws.id }, text: 'delegate-mobile-task' }), 'receipt');
      await expect.poll(() => held.has('delegate')).toBe(true);
      await phone.close();
      await expect.poll(async () => (await status()).devices[0]?.connected).toBe(false);
      completeToolTurn(held.get('delegate')!, 'delegate', 'host_sessions_create', {
        target: { targetRef }, name: 'mobile-review-worker', task: 'finish-mobile-worker',
        isolation: 'shared', select: false, notifyOnCompletion: route === 'mail',
        requirements: { sources: ['current'], criteria: [{ id: 'review', kind: 'review', description: '检查结果', required: true, source: 'current' }] }
      });
      const { sessionId } = await result('delegate');
      if (route === 'waitFor') await result('arm');
      await result('finish');
      if (route === 'waitFor') await result('reply');
      const worker = () => page.evaluate(async id => (await window.api.sessions.list()).sessions.find(s => s.id === id), sessionId);
      await expect.poll(async () => (await worker())?.workerDelivery?.review, { timeout: 15_000 }).toBe('pending');
      await expect.poll(() => held.has('review'), { timeout: 15_000 }).toBe(true);
      const delivery = (await worker())?.workerDelivery;
      expect(delivery?.turn?.messageId).toBeTruthy();
      completeToolTurn(held.get('review')!, 'review', 'host_sessions_review', {
        decision: 'verified', sessionId, deliveryRef: delivery?.deliveryRef,
        judgments: [{ id: 'review', evidence: delivery?.turn?.messageId, reason: 'Checked the Worker reply against the mobile request.' }]
      });
      await result('review');
      expect((await worker())?.workerDelivery?.review).toBe('verified');
      if (route === 'waitFor') {
        const successor = await result('successor');
        const launched = await page.evaluate(async id => (await window.api.sessions.list()).sessions.find(s => s.id === id), successor.sessionId);
        expect(launched).toMatchObject({ runtime: 'codex-gui', orchestrated: true, workspaceId: ws.id,
          workerDelivery: { origin: { remote: true, remoteScope: delivery?.origin?.remoteScope } } });
        expect(launched?.parentSessionId).toBeUndefined();
        const ledger = gateway.codexLedger!;
        await expect.poll(() => fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : '', { timeout: 20_000 })
          .toContain('offline-phone-codex-task');
      }
    } finally {
      model.closeAllConnections();
      await phone?.close();
      await gateway?.cleanup();
      await new Promise<void>(resolve => model.close(() => resolve()));
    }
  });
}

test('a Worker question without prose reaches the mobile recent summary and can be answered', async () => {
  const prompt = '开始验收。';
  const question = '要先验证哪个版本？';
  const reply = '已收到选择。';
  let deliverQuestion: (() => void) | undefined;
  const model = createServer((request, response) => {
    if (request.method !== 'POST') { response.end('{}'); return; }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const { messages } = JSON.parse(body) as { messages: { role: string; content?: unknown; tool_call_id?: string }[] };
      if (messages.some(message => message.role === 'tool' && message.tool_call_id === 'mobile-question')) {
        completeTurn(response, reply);
        return;
      }
      if (!messages.some(message => message.role === 'user' && JSON.stringify(message.content ?? '').includes(prompt))) {
        completeTurn(response, '夹具待命。');
        return;
      }
      const choice = { id: 'which', question, options: [{ label: '候选版' }, { label: '正式版' }] };
      const delta = { tool_calls: [{ index: 0, id: 'mobile-question', type: 'function', function: {
        name: 'host_ask', arguments: JSON.stringify({ kind: 'choice', questions: [choice] })
      } }] };
      const chunk = (value: object, finish_reason: string | null) => `data: ${JSON.stringify({
        id: 'native-mobile-question', object: 'chat.completion.chunk', choices: [{ index: 0, delta: value, finish_reason }]
      })}\n\n`;
      deliverQuestion = () => {
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        response.end(chunk(delta, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n');
      };
    });
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const modelBaseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  let gateway: Awaited<ReturnType<typeof launchGateway>> | undefined;
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    gateway = await launchGateway({ modelBaseUrl });
    const page = await gateway.app.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status().then(status => status.canPair))).toBe(true);
    const { target, link } = await page.evaluate(async () => {
      const { activeWorkspaceId: workspaceId } = await window.api.workspaces.list();
      if (!workspaceId) throw new Error('Demo workspace did not load');
      const worker = await window.api.sessions.create({ name: '手机待确认的 Worker', workspaceId, runtime: 'pi', guiMode: 'ask', force: true, activate: false });
      const result = await window.api.mobileRemote.createInvite();
      if (!result.ok) throw new Error('Desktop could not generate a mobile invite');
      return { target: { kind: 'worker' as const, id: worker.id }, link: result.invite.link };
    });
    const client = phone = await connectPhone(link);
    const readRow = async () => {
      const snapshot = getPayload(await client.request({ type: 'snapshotPage' }), 'snapshotPage');
      if (snapshot.unchanged) throw new Error('Expected a complete snapshot page');
      const row = snapshot.conversations.find(item => item.target.id === target.id);
      if (!row) throw new Error('Worker not projected to mobile');
      return row;
    };
    const empty = await readRow();
    const rail = page.locator(`[data-session-row="${target.id}"] .session-state`);
    expect(empty.hasMessages).not.toBe(true);
    expect(empty.preview).toBeUndefined();

    const readThread = async () => getPayload(await client.request({ type: 'thread', target }), 'thread');
    expect((await readThread()).turnState).toBe('idle');
    getPayload(await client.request({ type: 'send', target, text: prompt }), 'receipt');
    await expect.poll(() => !!deliverQuestion).toBe(true);
    expect(await readThread()).toMatchObject({ turnState: 'processing', board: { group: 'working', state: 'working' } });
    await expect(rail).toHaveAttribute('aria-label', '执行中');
    deliverQuestion?.();
    await expect.poll(readRow, { timeout: 20_000 }).toMatchObject({
      hasMessages: true, preview: expect.stringContaining(question), board: { group: 'needsYou', state: 'question' }
    });
    const readCard = async () => (await readThread()).messages.find(message => message.question?.text.includes(question));
    expect(await readThread()).toMatchObject({ turnState: 'waiting', board: { group: 'needsYou', state: 'question' } });
    await expect(rail).toHaveAttribute('aria-label', '待答复');
    // The peek moves continuously. Exercise its keyboard path without waiting for a stationary hover target.
    const peek = page.getByRole('button', { name: /^展开全局看板/ });
    await expect(peek).toBeVisible();
    await peek.press('Enter');
    const inColumn = (group: 'needsYou' | 'done') =>
      page.locator(`.board-grid [data-zone="${group}"] .board-card`).filter({ hasText: '手机待确认的 Worker' });
    await expect(inColumn('needsYou').locator('.session-rail-status')).toHaveText('待答复');
    await expect(inColumn('needsYou')).toContainText(question);
    const card = await readCard();
    expect(card?.text).toBe('');
    const questionId = card?.question?.id;
    if (!questionId) throw new Error('Mobile thread is missing the pending question');
    getPayload(await client.request({ type: 'answer', target, questionId, answer: '候选版' }), 'receipt');
    await expect.poll(readCard, { timeout: 15_000 }).toMatchObject({
      text: expect.stringContaining(reply), question: { status: 'answered', answers: [{ id: 'which', selected: ['候选版'] }] }
    });
    await expect.poll(async () => (await readThread()).turnState).toBe('idle');
    await expect.poll(readRow).toMatchObject({ preview: expect.stringContaining(reply), board: { group: 'done', state: 'reply' } });
    await expect(rail).toHaveAttribute('aria-label', '已回复');
    await expect(inColumn('needsYou')).toHaveCount(0);
    await expect(inColumn('done').locator('.session-rail-status')).toHaveText('已回复');
    await expect(inColumn('done')).toContainText(reply);
  } finally {
    await phone?.close();
    await gateway?.cleanup();
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});

test('two paired desktop hosts isolate workers, models, attachments, and workspace avatars', async () => {
  test.setTimeout(65_000);
  const input = '原生手机通过直连回复指定 Worker';
  const output = '指定 Worker 已收到，处理完成。\n\n' + '这段验收正文用于测量同一会话的重复传输。'.repeat(250);
  const fileText = '手机上传的文档字节见证标记';
  const picture = await sharp({ create: { width: 48, height: 32, channels: 3, background: '#235c45' } }).png().toBuffer();
  const richOutput = '图片和文档已收到。\n\n| 类型 | 数量 |\n|---|---:|\n| 附件 | 2 |\n\n```mermaid\nflowchart LR\n手机 --> 宿主\n```';
  const modelInputs: string[] = [];
  const richInputs: Array<{ model: string; hasImage: boolean }> = [];
  const model = createServer((request, response) => {
    if (request.method !== 'POST') { response.end('{}'); return; }
    let body = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const submitted = JSON.parse(body) as { model: string; messages: Array<{ role: string; content: unknown }> };
      const userContent = JSON.stringify(submitted.messages.filter(item => item.role === 'user').at(-1)?.content ?? '');
      if (userContent.includes(input)) {
        modelInputs.push(input);
        completeTurn(response, output);
      } else if (userContent.includes(fileText)) {
        richInputs.push({ model: submitted.model, hasImage: userContent.includes('data:image/') });
        completeTurn(response, richOutput);
      } else completeTurn(response, '隔离验收用模型。');
    });
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const modelBaseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  const gateways: Awaited<ReturnType<typeof launchGateway>>[] = [];
  const phones: Awaited<ReturnType<typeof connectPhone>>[] = [];
  try {
    const launchPair = async (name: string, phase: 'needs_you' | 'done', avatar: string) => {
      const gateway = await launchGateway({ modelBaseUrl });
      gateways.push(gateway);
      const page = await gateway.app.firstWindow();
      await expect(page.locator('.app-shell')).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status().then(status => status.canPair))).toBe(true);
      const initial = await page.evaluate(async ({ name, phase, avatar }) => {
        const { activeWorkspaceId: workspaceId } = await window.api.workspaces.list();
        if (!workspaceId) throw new Error('Demo workspace did not load');
        const configured = await window.api.workspaces.update(workspaceId, { avatar });
        if (configured && 'ok' in configured && !configured.ok) throw new Error('Workspace avatar was not saved');
        const worker = await window.api.sessions.create({ name, workspaceId, runtime: 'pi', guiMode: 'ask', force: true, activate: false });
        await window.api.sessions.setPhase(worker.id, { value: phase });
        const active = await window.api.sessions.create({ name: '桌面当前选中的另一个 Worker', workspaceId, runtime: 'pi', guiMode: 'ask', force: true });
        await window.api.sessions.select(active.id);
        const result = await window.api.mobileRemote.createInvite();
        if (!result.ok) throw new Error('Desktop could not generate a mobile invite');
        return { workspaceId, target: { kind: 'worker' as const, id: worker.id }, activeId: active.id, link: result.invite.link };
      }, { name, phase, avatar });
      const phone = await connectPhone(initial.link);
      phones.push(phone);
      await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status().then(status => status.devices))).toMatchObject([
        { id: phone.credentialId, connected: true }
      ]);
      return { ...initial, page, phone };
    };
    const first = await launchPair('宿主 A · 原生回复验收', 'needs_you', 'builtin-workspace:gamepad');
    const second = await launchPair('宿主 B · 看板隔离验收', 'done', `data:image/png;base64,${picture.toString('base64')}`);
    expect(first.phone.hostId).not.toBe(second.phone.hostId);
    expect(first.workspaceId).toBe(second.workspaceId);
    const [firstBoard, secondBoard] = await Promise.all([first, second].map(async ({ phone }) =>
      getPayload(await phone.request({ type: 'snapshotPage' }), 'snapshotPage')));
    if (firstBoard.unchanged || secondBoard.unchanged) throw new Error('Initial device snapshots must include rows');
    expect(firstBoard.revision).toMatch(MOBILE_SNAPSHOT_REVISION);
    expect(secondBoard.revision).toMatch(MOBILE_SNAPSHOT_REVISION);
    expect(firstBoard.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: { kind: 'agent', id: first.workspaceId }, workspaceId: first.workspaceId, icon: 'builtin-workspace:gamepad' })
    ]));
    const avatarTarget = { kind: 'agent' as const, id: second.workspaceId };
    const avatarId = secondBoard.agents.find(agent => agent.target.id === avatarTarget.id)?.icon?.match(/^muster-mobile-avatar:([a-f0-9]{32})$/)?.[1];
    if (!avatarId) throw new Error('Custom workspace icon was not projected as a media reference');
    const avatarAction = { type: 'workspaceAvatar' as const, target: avatarTarget, imageId: avatarId };
    expect(await first.phone.request(avatarAction)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const avatar = getPayload(await second.phone.request(avatarAction), 'image');
    expect(await sharp(Buffer.from(avatar.data, 'base64')).metadata()).toMatchObject({ format: 'png', width: 48, height: 32 });
    expect(firstBoard.conversations).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: first.target, title: '宿主 A · 原生回复验收', phase: 'needs_you' })
    ]));
    expect(secondBoard.conversations).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: second.target, title: '宿主 B · 看板隔离验收', phase: 'done' })
    ]));
    expect(firstBoard.conversations.some(item => item.target.id === second.target.id)).toBe(false);
    expect(secondBoard.conversations.some(item => item.target.id === first.target.id)).toBe(false);
    expect(await second.phone.request({ type: 'thread', target: first.target })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(getPayload(await first.phone.request({ type: 'thread', target: first.target }), 'thread')).toMatchObject({ canSend: true, workspaceId: first.workspaceId });

    getPayload(await first.phone.request({ type: 'send', target: first.target, text: input }), 'receipt');
    await expect.poll(() => modelInputs, { timeout: 8000 }).toEqual([input]);
    await expect.poll(async () => getPayload(await first.phone.request({
      type: 'thread', target: first.target
    }), 'thread').messages.map(({ role, text }) => ({ role, text })), { timeout: 8000 }).toEqual([
      { role: 'user', text: input }, { role: 'assistant', text: output }
    ]);
    const desktopHistory = await first.page.evaluate(async ({ target, activeId }) => ({
      selected: (await window.api.sessions.list()).activeId,
      destination: (await window.api.agentSession.historyRange(target.id))?.messages ?? [],
      unrelated: (await window.api.agentSession.historyRange(activeId))?.messages ?? []
    }), { target: first.target, activeId: first.activeId });
    expect(desktopHistory.selected).toBe(first.activeId);
    expect(desktopHistory.destination.filter(message => message.role === 'user').map(guiMessageText)).toEqual([input]);
    expect(desktopHistory.destination.some(message => message.host && guiMessageText(message) === input)).toBe(false);
    expect(desktopHistory.unrelated.some(message => guiMessageText(message).includes(input))).toBe(false);
    expect(getPayload(await second.phone.request({ type: 'thread', target: second.target }), 'thread').messages).toEqual([]);

    expect(first.phone.supportsThreadRevisions).toBe(true);
    const latest = { type: 'thread' as const, target: first.target };
    const complete = getPayload(await first.phone.request(latest), 'thread');
    const revision = complete.revision;
    if (!revision) throw new Error('Desktop did not return a thread revision');
    expect(revision).toMatch(MOBILE_THREAD_REVISION);
    const baseline: number[] = [];
    const conditional: number[] = [];
    for (let round = 0; round < 3; round++) {
      const full = await first.phone.requestMeasured(latest);
      expect(getPayload(full.reply, 'thread')).toEqual(complete);
      const stable = await first.phone.requestMeasured({ ...latest, revision });
      expect(getPayload(stable.reply, 'threadUnchanged')).toEqual({ type: 'threadUnchanged', revision });
      expect(full.bytes).toBeGreaterThan(12_000);
      expect(stable.bytes).toBeLessThan(240);
      baseline.push(full.bytes);
      conditional.push(stable.bytes);
    }
    console.info(`Stable thread DataChannel response bytes over three reads, full ${baseline.join(', ')} and conditional ${conditional.join(', ')}`);
    expect(await second.phone.request({ ...latest, revision })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const composer = complete.composer;
    expect(composer?.attachments?.maxFiles).toBeGreaterThanOrEqual(2);
    const selected = composer?.models.find(option => option.label === 'Mock Vision');
    expect(selected).toMatchObject({ acceptsImages: true });
    if (!selected) throw new Error('Host did not expose the configured image model');
    expect(await second.phone.request({ type: 'setModel', target: first.target, modelId: selected.id })).toMatchObject({ ok: false });
    getPayload(await first.phone.request({ type: 'setModel', target: first.target, modelId: selected.id }), 'receipt');
    const changed = getPayload(await first.phone.request({ ...latest, revision }), 'thread');
    expect(changed.composer?.modelId).toBe(selected.id);
    expect(changed.revision).not.toBe(revision);
    expect(changed.messages).toEqual(complete.messages);

    const uploads = [
      { fileId: randomBytes(16).toString('hex'), name: '验证.png', mimeType: 'image/png', bytes: picture },
      { fileId: randomBytes(16).toString('hex'), name: '笔记.txt', mimeType: 'text/plain', bytes: Buffer.from(fileText) }
    ];
    const attachmentIds = uploads.map(file => file.fileId);
    async function stageFiles(phone: Awaited<ReturnType<typeof connectPhone>>) {
      for (const { fileId, name, mimeType, bytes } of uploads) {
        getPayload(await phone.request({ type: 'upload', target: first.target, fileId, name, mimeType,
          size: bytes.length, offset: 0, data: bytes.toString('base64') }), 'receipt');
      }
    }
    const send = { type: 'send' as const, target: first.target, text: '', attachmentIds };
    const requestId = randomBytes(16).toString('hex');
    const grant = first.phone.reconnectLink();
    await expect.poll(async () => {
      await stageFiles(first.phone);
      const result = await first.phone.request(send, requestId);
      if (!result.ok && result.error.code !== 'busy') throw new Error(`Host rejected the first attachment send: ${result.error.code}`);
      return result.ok;
    }, { timeout: 12_000 }).toBe(true);
    await expect.poll(() => richInputs, { timeout: 8000 }).toEqual([{ model: 'mock-vision', hasImage: true }]);
    // Treat the receipt as lost on the client. A phone recovering its draft
    // re-uploads the same bytes before retrying the same request ID.
    await first.phone.close();
    const recovered = await connectPhone(grant);
    phones.push(recovered);
    expect(recovered.credentialId).toBe(first.phone.credentialId);
    await stageFiles(recovered);
    getPayload(await recovered.request(send, requestId), 'receipt');
    await expect.poll(async () => getPayload(await recovered.request({ type: 'thread', target: first.target }), 'thread').messages.at(-1)?.text,
      { timeout: 8000 }).toBe(richOutput);
    const withAttachments = getPayload(await recovered.request({ ...latest, revision: changed.revision }), 'thread');
    expect(withAttachments.revision).not.toBe(changed.revision);
    const { messages } = withAttachments;
    expect(messages.at(-1)?.parts).toMatchObject([{ kind: 'text', text: richOutput }]);
    const mediaMessages = messages.filter(message => message.attachments?.length);
    expect(mediaMessages).toHaveLength(1);
    expect(richInputs).toEqual([{ model: 'mock-vision', hasImage: true }]);
    const media = mediaMessages[0];
    expect(media?.attachments).toEqual(['验证.png', '笔记.txt']);
    const imageId = media?.images?.find(image => image.name === '验证.png')?.id;
    if (!media || !imageId) throw new Error('Uploaded image was not projected into the mobile transcript');
    const image = getPayload(await recovered.request({ type: 'image', target: first.target, messageId: media.id, imageId }), 'image');
    expect(await sharp(Buffer.from(image.data, 'base64')).metadata()).toMatchObject({ format: 'png', width: 48, height: 32 });
    expect(messages.every(message => !message.text.includes(fileText))).toBe(true);
  } finally {
    await Promise.allSettled(phones.map(phone => phone.close()));
    await Promise.allSettled(gateways.map(gateway => gateway.cleanup()));
    model.closeAllConnections();
    await new Promise<void>(resolve => model.close(() => resolve()));
  }
});

async function startLoopbackSignal() {
  const relayModule = '../../scripts/mobile-rendezvous.mjs';
  const { createMobileRendezvousServer }: {
    createMobileRendezvousServer: (options: { key: string }) => { server: ReturnType<typeof createServer>; close(): Promise<void> };
  } = await import(relayModule);
  const key = randomBytes(32).toString('hex');
  const relay = createMobileRendezvousServer({ key });
  relay.server.listen(0, '127.0.0.1');
  await once(relay.server, 'listening');
  const origin = `http://127.0.0.1:${(relay.server.address() as AddressInfo).port}`;
  let closing: Promise<void> | undefined;
  return { origin, key, signal: new URL(MOBILE_CONNECT_PATH, origin).href, close: () => closing ??= relay.close() };
}

test('desktop rendezvous settings survive restart and clearing them keeps an established phone connected', async () => {
  test.setTimeout(65_000);
  const relay = await startLoopbackSignal();
  const { origin, key, signal } = relay;
  let gateway: Awaited<ReturnType<typeof launchGateway>> | undefined;
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    gateway = await launchGateway({ testCipher: true });
    let page = await gateway.app.firstWindow();
    const status = () => page.evaluate(() => window.api.mobileRemote.status());
    const saved = { source: 'saved', origin, hasKey: true };
    const readSnapshot = async (client: Awaited<ReturnType<typeof connectPhone>>) => {
      const snapshot = getPayload(await client.request({ type: 'snapshot' }), 'snapshot');
      expect(snapshot.agents.some(agent => agent.workspaceId === 'demo-playground')).toBe(true);
    };
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(status).toMatchObject({ canPair: true, rendezvousSettings: { source: 'none', hasKey: false } });

    await page.getByRole('button', { name: '设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByRole('button', { name: '远程访问', exact: true }).click();
    const address = settings.getByLabel('公网信令地址', { exact: true });
    const deploymentKey = settings.getByLabel('部署密钥', { exact: true });
    await address.fill(origin);
    await deploymentKey.fill(key);
    await settings.getByRole('button', { name: '保存公网配置', exact: true }).click();
    await expect.poll(status).toMatchObject({ rendezvousReady: true, rendezvousSettings: saved });
    await expect(deploymentKey).toHaveValue('');
    expect(JSON.stringify(await status())).not.toContain(key);
    const legacy = await page.evaluate(() => window.api.webAccess.status());
    expect(await invokeViaLegacyGateway(legacy.port, legacy.token, 'mobileRemote:saveRendezvous', [null])).toMatchObject({ ok: false });
    await expect.poll(status).toMatchObject({ rendezvousReady: true, rendezvousSettings: saved });

    const retained = await page.evaluate(url => window.api.mobileRemote.saveRendezvous({ origin: url }), origin);
    expect(retained).toMatchObject({ ok: true, status: { rendezvousSettings: saved } });
    expect(JSON.stringify(retained)).not.toContain(key);
    const changedOrigin = origin.replace('127.0.0.1', 'localhost');
    const missingKey = await page.evaluate(url => window.api.mobileRemote.saveRendezvous({ origin: url }), changedOrigin);
    expect(missingKey).toMatchObject({ ok: false });
    await expect.poll(status).toMatchObject({ rendezvousReady: true, rendezvousSettings: saved });

    const invite = await page.evaluate(() => window.api.mobileRemote.createInvite());
    if (!invite.ok) throw new Error('The isolated desktop could not generate a rendezvous invitation');
    phone = await connectPhone(invite.invite.link, signal);
    await readSnapshot(phone);
    const reconnectLink = phone.reconnectLink();
    const pairedId = phone.credentialId;
    await phone.close();
    phone = undefined;

    const restarted = await gateway.restart();
    page = await restarted.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(status).toMatchObject({ rendezvousReady: true, rendezvousSettings: saved,
      devices: [expect.objectContaining({ id: pairedId })] });
    expect(JSON.stringify(await status())).not.toContain(key);
    phone = await connectPhone(reconnectLink, signal);
    expect(phone.credentialId).toBe(pairedId);

    const cleared = await page.evaluate(() => window.api.mobileRemote.saveRendezvous(null));
    expect(cleared).toMatchObject({ ok: true, status: { rendezvousReady: false, rendezvousSettings: { source: 'none', hasKey: false } } });
    await readSnapshot(phone);
    const next = await page.evaluate(() => window.api.mobileRemote.createInvite());
    if (!next.ok) throw new Error('The isolated desktop could not generate a LAN invitation');
    const web = await page.evaluate(() => window.api.webAccess.status());
    expect(parseMobilePairingCode(next.invite.link)?.endpoint).toBe(`http://127.0.0.1:${web.port}${MOBILE_CONNECT_PATH}`);
  } finally {
    await Promise.allSettled([phone?.close(), gateway?.cleanup(), relay.close()]);
  }
});

test('a LAN-paired phone learns new signaling routes over its authorized channel and reconnects through them', async () => {
  test.setTimeout(65_000);
  let first: Awaited<ReturnType<typeof startLoopbackSignal>> | undefined;
  let second: Awaited<ReturnType<typeof startLoopbackSignal>> | undefined;
  let gateway: Awaited<ReturnType<typeof launchGateway>> | undefined;
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    first = await startLoopbackSignal();
    second = await startLoopbackSignal();
    gateway = await launchGateway({ testCipher: true });
    const page = await gateway.app.firstWindow();
    const status = () => page.evaluate(() => window.api.mobileRemote.status());
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(status).toMatchObject({ canPair: true, rendezvousReady: false });
    const initial = await page.evaluate(() => window.api.mobileRemote.createInvite());
    if (!initial.ok) throw new Error('LAN invitation is unavailable');
    const code = parseMobilePairingCode(initial.invite.link);
    if (!code) throw new Error('Malformed LAN invitation');
    const endpoints = [code.endpoint];
    phone = await connectPhone(initial.invite.link);
    expect(phone.signalRoutes()?.endpoints).toEqual(endpoints);
    const grant = parseMobileInvite(phone.reconnectLink());
    if (!grant) throw new Error('No authorized phone grant');

    for (const relay of [first, second]) {
      const saved = await page.evaluate(config => window.api.mobileRemote.saveRendezvous(config), { origin: relay.origin, key: relay.key });
      expect(saved).toMatchObject({ ok: true });
      await expect.poll(status).toMatchObject({ rendezvousReady: true, devices: [expect.objectContaining({ id: grant.credentialId })] });
      await expect.poll(() => phone?.signalRoutes()?.endpoints).toEqual([...(endpoints ?? []), relay.signal]);
      expect(getPayload(await phone.request({ type: 'snapshot' }), 'snapshot').agents.length).toBeGreaterThan(0);
      const learned = phone.signalRoutes();
      if (!learned) throw new Error('The phone did not receive the new routes');
      await phone.close();
      phone = await connectPhone(formatMobileInvite({ ...grant, ...learned }), relay.signal);
      expect(phone.credentialId).toBe(grant.credentialId);
      expect(getPayload(await phone.request({ type: 'snapshot' }), 'snapshot').agents.length).toBeGreaterThan(0);
    }

    await second.close();
    await expect.poll(status).toMatchObject({ rendezvousReady: false });
    expect(phone.signalRoutes()?.endpoints).toContain(second.signal);
    const cleared = await page.evaluate(() => window.api.mobileRemote.saveRendezvous(null));
    expect(cleared).toMatchObject({ ok: true });
    await expect.poll(() => phone?.signalRoutes()?.endpoints).toEqual(endpoints);
    expect(getPayload(await phone.request({ type: 'snapshot' }), 'snapshot').agents.length).toBeGreaterThan(0);
  } finally {
    await Promise.allSettled([phone?.close(), gateway?.cleanup(), first?.close(), second?.close()]);
  }
});

test('Cloudflare rendezvous pairs two phones with two desktops and carries only signaling', async () => {
  test.skip(process.env.MUSTER_TEST_CLOUDFLARE !== '1', 'Opt in after installing the standalone Worker test dependencies');
  test.setTimeout(75_000);
  const { startLocalRendezvous } = await import('../../apps/mobile-signaling/test/runtime.mjs');
  const key = randomBytes(32).toString('hex');
  const rendezvous = await startLocalRendezvous(key);
  const signalingEndpoint = new URL(MOBILE_CONNECT_PATH, rendezvous.origin).href;
  const gateways: Awaited<ReturnType<typeof launchGateway>>[] = [];
  const phones: Awaited<ReturnType<typeof connectPhone>>[] = [];
  let signalingClosed = false;
  try {
    for (const avatar of ['builtin-workspace:design', 'builtin-workspace:development']) {
      const gateway = await launchGateway({ rendezvous: { origin: rendezvous.origin, key } });
      gateways.push(gateway);
      const page = await gateway.app.firstWindow();
      await expect(page.locator('.app-shell')).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status().then(status => status.rendezvousReady))).toBe(true);
      const workspaceId = await page.evaluate(async icon => {
        const { activeWorkspaceId } = await window.api.workspaces.list();
        if (!activeWorkspaceId) throw new Error('Demo workspace did not load');
        await window.api.workspaces.update(activeWorkspaceId, { avatar: icon });
        return activeWorkspaceId;
      }, avatar);
      const paired: Awaited<ReturnType<typeof connectPhone>>[] = [];
      for (let index = 0; index < 2; index++) {
        const invitation = await page.evaluate(() => window.api.mobileRemote.createInvite());
        if (!invitation.ok) throw new Error('Desktop failed to create a one-time invitation');
        const phone = await connectPhone(invitation.invite.link, signalingEndpoint);
        phones.push(phone);
        paired.push(phone);
        const snapshot = getPayload(await phone.request({ type: 'snapshot' }), 'snapshot');
        expect(snapshot.agents.find(agent => agent.workspaceId === workspaceId)?.icon).toBe(avatar);
      }
      expect(paired[0].hostId).toBe(paired[1].hostId);
      expect(paired[0].credentialId).not.toBe(paired[1].credentialId);
      await expect.poll(() => page.evaluate(() => window.api.mobileRemote.status().then(status =>
        status.devices.filter(device => device.connected).length))).toBe(2);
    }
    expect(new Set(phones.map(phone => phone.hostId)).size).toBe(2);

    const invalid = await fetch(signalingEndpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'snapshot', hostId: phones[0].hostId }),
    });
    expect(invalid.status).toBe(400);

    await rendezvous.close();
    signalingClosed = true;
    expect(phones.every(phone => phone.supportsSnapshotPages)).toBe(true);
    const snapshots = await Promise.all(phones.map(async phone => getPayload(await phone.request({ type: 'snapshotPage' }), 'snapshotPage')));
    expect(snapshots.every(snapshot => !snapshot.unchanged && snapshot.agents.length > 0)).toBe(true);
    const poll = await Promise.all(phones.map((phone, index) => phone.request({ type: 'snapshotPage', revision: snapshots[index].revision })));
    expect(poll.map(response => getPayload(response, 'snapshotPage').unchanged)).toEqual(Array(4).fill(true));
  } finally {
    await Promise.allSettled(phones.map(phone => phone.close()));
    await Promise.allSettled(gateways.map(gateway => gateway.cleanup()));
    if (!signalingClosed) await rendezvous.close();
  }
});

test('official mobile pairing generates a working first QR without configuration and reconnects after restart', async ({}, info) => {
  const live = process.env.MUSTER_TEST_OFFICIAL_PUBLIC_RENDEZVOUS === '1';
  test.skip(!live && process.env.MUSTER_TEST_CLOUDFLARE !== '1', 'Opt in to local Workerd or the existing official service');
  test.setTimeout(65_000);
  const runtime = live ? undefined : await import('../../apps/mobile-signaling/test/runtime.mjs');
  const local = await runtime?.startLocalRendezvous(undefined, { hosted: true });
  const origin = local?.origin ?? OFFICIAL_MOBILE_RENDEZVOUS_ORIGIN;
  const endpoint = new URL(MOBILE_CONNECT_PATH, origin).href;
  const packagedExecutable = live ? process.env.MUSTER_TEST_OFFICIAL_PACKAGED_EXECUTABLE : undefined;
  const gateway = await launchGateway({ officialOrigin: packagedExecutable ? undefined : origin, packagedExecutable });
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    expect(await gateway.app.evaluate(() => process.env.NODE_ENV_ELECTRON_VITE)).toBeUndefined();
    const page = await gateway.app.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    if (packagedExecutable) {
      const setup = page.locator('.setup-dialog');
      await setup.getByRole('button', { name: '继续', exact: true }).click({ timeout: 60_000 });
      await setup.getByRole('button', { name: '去模型设置', exact: true }).click();
    } else {
      await page.getByRole('button', { name: '设置', exact: true }).click();
    }
    const settings = page.getByRole('dialog', { name: '设置', exact: true });
    await settings.getByRole('button', { name: '远程访问', exact: true }).click();
    const pairing = settings.getByRole('region', { name: 'Muster 手机 App' });
    await expect(pairing.getByText('自托管信令')).toBeVisible();
    await expect(pairing.getByLabel('部署密钥')).toHaveCount(0);
    await expect(pairing.getByLabel('公网信令地址')).toHaveCount(0);
    const before = await page.evaluate(() => window.api.mobileRemote.status());
    expect(before).toMatchObject({ rendezvousReady: false, rendezvousSettings: { source: 'official' } });

    await pairing.getByRole('button', { name: '生成配对码', exact: true }).click();
    await expect(pairing.getByRole('img', { name: '手机 App 配对二维码' })).toBeVisible({ timeout: 10_000 });
    const link = await pairing.getByRole('textbox', { name: '手机配对链接' }).inputValue();
    await pairing.screenshot({ path: info.outputPath('official-mobile-pairing-dark.png'), animations: 'disabled' });
    await page.evaluate(() => window.api.themes.activate('light'));
    await page.setViewportSize({ width: 800, height: 720 });
    await pairing.screenshot({ path: info.outputPath('official-mobile-pairing-light-narrow.png'), animations: 'disabled' });

    phone = await connectPhone(link, endpoint);
    const snapshot = getPayload(await phone.request({ type: 'snapshot' }), 'snapshot');
    expect(Array.isArray(snapshot.agents)).toBe(true);
    const reconnect = phone.reconnectLink();
    await phone.close();
    const restarted = await (await gateway.restart()).firstWindow();
    await expect.poll(() => restarted.evaluate(() => window.api.mobileRemote.status().then(status => status.rendezvousReady)),
      { timeout: 15_000 }).toBe(true);
    phone = await connectPhone(reconnect, endpoint);
    expect(getPayload(await phone.request({ type: 'snapshot' }), 'snapshot').agents).toEqual(snapshot.agents);
  } finally {
    await Promise.allSettled([phone?.close(), gateway.cleanup(), local?.close()]);
  }
});

test('configured HTTPS rendezvous forwards a paired desktop snapshot and authenticated revocation', async () => {
  test.skip(process.env.MUSTER_TEST_PUBLIC_RENDEZVOUS !== '1', 'Opt in with an existing HTTPS rendezvous configuration');
  test.setTimeout(65_000);
  const origin = process.env.MUSTER_MOBILE_RENDEZVOUS_URL;
  const key = process.env.MUSTER_MOBILE_RENDEZVOUS_KEY;
  if (!origin || !key || new URL(origin).protocol !== 'https:') throw new Error('Configure the existing HTTPS rendezvous before running this smoke test');
  const gateway = await launchGateway({ rendezvous: { origin, key } });
  let phone: Awaited<ReturnType<typeof connectPhone>> | undefined;
  try {
    const page = await gateway.app.firstWindow();
    await expect(page.locator('.app-shell')).toBeVisible();
    await expect.poll(() => page.evaluate(async () => (await window.api.mobileRemote.status()).rendezvousReady),
      { timeout: 15_000 }).toBe(true);
    const invitation = await page.evaluate(() => window.api.mobileRemote.createInvite());
    if (!invitation.ok) throw new Error('The isolated desktop could not generate an invitation');
    phone = await connectPhone(invitation.invite.link, new URL(MOBILE_CONNECT_PATH, origin).href);
    const snapshot = getPayload(await phone.request({ type: 'snapshotPage' }), 'snapshotPage');
    expect(!snapshot.unchanged && snapshot.agents.some(agent => agent.workspaceId === 'demo-playground')).toBe(true);
    const revoked = await page.evaluate(async id => (await window.api.mobileRemote.revoke(id)).ok, phone.credentialId);
    expect(revoked).toBe(true);
    expect(await phone.receivedRevocation()).toBe(true);
  } finally {
    await phone?.close();
    await gateway.cleanup();
  }
});
