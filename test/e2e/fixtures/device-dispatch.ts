import { expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createServer, type ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { guiMessageText } from '../../../src/shared/guiWorker';
import { encodeComposerObjectReference } from '../../../src/shared/composerObjectReferences';
import { defaultRootFor } from '../../../src/shared/workspaceRoots';

function complete(res: ServerResponse, text: string, tool?: { id: string; args: string; name?: string }) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const emit = (delta: object, finish_reason: string | null) => res.write('data: ' + JSON.stringify({
    id: 'fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }]
  }) + '\n\n');
  emit(tool ? { tool_calls: [{ index: 0, id: tool.id, type: 'function',
    function: { name: tool.name ?? 'host_sessions_create', arguments: tool.args } }] } : { content: text }, null);
  emit({}, tool ? 'tool_calls' : 'stop');
  res.end('data: [DONE]\n\n');
}

/** Two real Pi hosts use the same catalog entry and different loopback model accounts. */
export async function runDeviceTasks(win: Page, host: Page, workspaceId: string, roots: { a: string; b: string },
  interrupt: (finishRemote: () => void) => Promise<void>) {
  const replies = new Map<string, string>();
  const workers: { res: ServerResponse; account?: string; input: string }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(Buffer.from(part));
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    const last = payload.messages.at(-1);
    const text = typeof last.content === 'string' ? last.content : last.content.map((p: { text?: string }) => p.text ?? '').join('');
    if (last.role === 'tool' && last.tool_call_id === 'finishDeviceTask') {
      replies.set('finishDeviceTask', text);
      complete(res, 'Remote result ready.');
      return;
    }
    if (payload.model === 'worker-fixture' && /device-fixture-(first|second|third|again|rework)/.test(text)) {
      workers.push({ res, account: req.headers.authorization, input: text });
      return;
    }
    if (last.role === 'tool') replies.set(last.tool_call_id, text);
    const call = last.role === 'user' && /launch-fixture:(\w+) (\{.*\})$/.exec(text.trim());
    complete(res, 'OK', call ? { id: call[1], args: call[2] } : undefined);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1';
    const configure = (page: Page, apiKey: string) => page.evaluate(async ({ baseUrl, apiKey }) => {
      await window.api.config.update({ llm: { activeProviderId: 'device-fixture', activeModelId: 'scheduler-fixture', providers: [{
        id: 'device-fixture', name: 'Fixture', api: 'openai-completions', baseUrl, apiKey,
        models: [{ id: 'scheduler-fixture', name: 'Scheduler' }, { id: 'worker-fixture', name: 'Worker' }]
      }] } });
    }, { baseUrl, apiKey });
    await configure(win, 'fixture-A');
    await configure(host, 'fixture-B');
    expect(await win.evaluate(id => window.api.sshWorkspace.overview(id, true), workspaceId))
      .toMatchObject({ ok: true, overview: { localLimit: 1 } });
    const ws = (await win.evaluate(() => window.api.config.get())).workspaces.find(row => row.id === workspaceId)!;
    const scope = { workspaceId, rootId: defaultRootFor(ws).id, rootsRevision: ws.rootsRevision ?? 0 };
    const { targetRef } = await win.evaluate(scope => window.api.workerRouting.reference({
      scope, config: { harnessId: 'muster-core', runtimeId: 'pi', surface: 'gui',
        model: { providerId: 'device-fixture', modelId: 'worker-fixture' } }
    }), scope);
    const launch = async (id: string) => {
      await expect.poll(() => win.evaluate(id => window.api.chat.state(id).then(state => state.busy), workspaceId)).toBe(false);
      const args = { target: { targetRef }, name: id, task: 'device-fixture-' + id,
        isolation: 'isolated', select: false, notifyOnCompletion: false };
      const text = 'launch-fixture:' + id + ' ' + JSON.stringify(args);
      const sent = await win.evaluate(({ text, workspaceId }) => window.api.chat.send(text, workspaceId), { text, workspaceId });
      expect(sent.accepted, sent.error).toBe(true);
      await expect.poll(() => replies.get(id), { timeout: 25_000 }).toBeDefined();
      const reply = JSON.parse(replies.get(id)!);
      if (id === 'third') {
        expect(reply).toMatchObject({ ok: true, result: { status: 'queued', queueId: expect.any(String) } });
        return reply.result.queueId as string;
      }
      expect(reply).toMatchObject({ ok: true, result: { status: 'starting', sessionId: expect.any(String) } });
      return reply.result.sessionId as string;
    };
    const session = (id: string) => win.evaluate(async id => (await window.api.sessions.list()).sessions.find(row => row.id === id), id);
    const first = await launch('first');
    await expect.poll(() => workers[0]?.account, { timeout: 15_000 }).toBe('Bearer fixture-A');
    expect((await session(first))?.deviceExecution).toBeUndefined();
    const job = await launch('second');
    const proxy = await session(job);
    expect(proxy?.deviceExecution, 'Second assignment uses a remote seat').toMatchObject({ job, label: expect.stringMatching(/^127\.0\.0\.1:\d+$/) });
    const history = () => win.evaluate(id => window.api.agentSession.historyRange(id), job);
    const nextRequest = async (index: number) => {
      await expect.poll(async () => workers[index]?.account ?? (await history())?.messages.at(-1)?.error,
        { timeout: 15_000 }).toBe('Bearer fixture-B');
      return workers[index];
    };
    const second = await nextRequest(1);
    expect(second.input).toContain('device-fixture-second');
    expect(second.input).toContain('assigned isolated worktree');
    await launch('third');
    expect(workers).toHaveLength(2);
    const peer = await host.evaluate(async job => (await window.api.sessions.list()).sessions.find(row => row.deviceWorker?.job === job), job);
    expect(peer?.deviceWorker?.base).toBe(proxy!.deviceExecution!.base);
    const localTree = proxy!.worktreePath!;
    const remoteTree = peer!.worktreePath!;
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(path.dirname(roots.a), 'empty') }
    }).trim();
    for (const [tree, root] of [[localTree, roots.a], [remoteTree, roots.b]]) {
      expect(fs.realpathSync(tree)).not.toBe(fs.realpathSync(root));
      expect(fs.realpathSync(path.resolve(tree, git(tree, 'rev-parse', '--git-common-dir')))).toBe(fs.realpathSync(path.join(root, '.git')));
    }
    fs.writeFileSync(path.join(remoteTree, 'device-result.txt'), 'computed by B\n');
    git(remoteTree, 'add', 'device-result.txt');
    git(remoteTree, '-c', 'user.name=Fixture', '-c', 'user.email=dev@example.org', 'commit', '-qm', 'device fixture result');
    complete(second.res, '', { id: 'finishDeviceTask', name: 'host_sessions_setStatus',
      args: JSON.stringify({ phase: 'done', note: 'Verified' }) });
    const answer = async () => {
      const state = await history();
      const last = state?.messages.at(-1);
      return !state?.busy && last?.role === 'assistant' ? last.error || guiMessageText(last) : '';
    };
    await expect.poll(answer, { timeout: 20_000 }).toBe('Remote result ready.');
    const remotePhase = await host.evaluate(async id => (await window.api.sessions.list()).sessions.find(row => row.id === id)?.phase, peer!.id);
    expect(JSON.parse(replies.get('finishDeviceTask')!)).toMatchObject({ ok: true });
    expect(remotePhase).toMatchObject({ value: 'done', source: 'model' });
    expect((await session(job))?.phase).toMatchObject({ value: 'done', source: 'model' });
    await expect.poll(async () => (await session(job))?.workerDelivery?.review).toBe('pending');
    expect(git(localTree, 'rev-parse', 'HEAD')).toBe(git(remoteTree, 'rev-parse', 'HEAD'));
    expect(fs.readFileSync(path.join(localTree, 'device-result.txt'), 'utf8')).toBe('computed by B\n');
    for (const root of [roots.a, roots.b]) expect(fs.existsSync(path.join(root, 'device-result.txt'))).toBe(false);
    const third = await nextRequest(2);
    expect(third.input).toContain('device-fixture-third');
    const next = await win.evaluate(async id => (await window.api.sessions.list()).sessions
      .find(row => row.deviceExecution && row.id !== id), job);
    expect(next?.deviceExecution?.profileId).toBe(proxy?.deviceExecution?.profileId);
    await interrupt(() => complete(third.res, 'Third result ready.'));
    await expect.poll(async () => {
      const result = await win.evaluate(id => window.api.agentSession.historyRange(id), next!.id);
      const last = result?.messages.at(-1);
      return !result?.busy && last?.role === 'assistant' ? last.error || guiMessageText(last) : '';
    }, { timeout: 20_000 }).toBe('Third result ready.');
    expect((await session(next!.id))?.phase?.value).not.toBe('done');
    const deliveryRef = (await session(job))?.workerDelivery?.deliveryRef;
    expect(deliveryRef).toBeTruthy();
    const revision = await win.evaluate(({ sessionId, deliveryRef }) => window.api.sessions.review({
      sessionId, decision: 'rejected', note: 'device-fixture-rework', deliveryRef
    }), { sessionId: job, deliveryRef });
    expect(revision.ok, revision.error ?? revision.message).toBe(true);
    const rework = await nextRequest(3);
    expect(rework.input).toContain('device-fixture-rework');
    expect(rework.input).not.toContain('宿主收信提醒');
    fs.appendFileSync(path.join(remoteTree, 'device-result.txt'), 'Reviewed on B\n');
    git(remoteTree, 'add', 'device-result.txt');
    git(remoteTree, '-c', 'user.name=Fixture', '-c', 'user.email=dev@example.org', 'commit', '-qm', 'review correction');
    complete(rework.res, 'Remote correction ready.');
    await expect.poll(answer, { timeout: 20_000 }).toBe('Remote correction ready.');
    expect(git(localTree, 'rev-parse', 'HEAD')).toBe(git(remoteTree, 'rev-parse', 'HEAD'));
    expect(await win.evaluate(id => window.api.agentSession.send(id, 'device-fixture-again'), job)).toMatchObject({ ok: true });
    complete((await nextRequest(4)).res, 'Same remote session.');
    await expect.poll(answer, { timeout: 20_000 }).toBe('Same remote session.');
    expect(await host.evaluate(async job => (await window.api.sessions.list()).sessions.filter(row => row.deviceWorker?.job === job).length, job)).toBe(1);
    complete(workers[0].res, 'Local result ready.');
    await expect.poll(() => win.evaluate(async id => (await window.api.agentSession.historyRange(id))?.busy, first)).toBe(false);
    expect(workers).toHaveLength(5);
    const changes = await win.evaluate(async id => [
      await window.api.agentSession.setModel(id, null),
      await window.api.agentSession.setMode(id, 'plan'),
      await window.api.agentSession.setThinking(id, null),
      await window.api.sessions.setConfigurePermissions(id, true)
    ], job);
    for (const reply of changes) expect(reply).toMatchObject({ ok: false, error: expect.stringContaining('远程工作区') });
    const reference = encodeComposerObjectReference({ kind: 'session', workspaceId, sessionId: first, title: 'Local worker' });
    const [file, draft, mail] = await win.evaluate(async ({ id, reference }) => [
      await window.api.agentSession.send(id, 'private attachment', [{ id: 'local-attachment', data: 'aGVsbG8=', mimeType: 'text/plain', name: 'local.txt' }]),
      await window.api.agentSession.send(id, reference),
      await window.api.sessions.sendMessage({ sessionId: id, text: reference })
    ], { id: job, reference });
    for (const reply of [file, draft]) expect(reply).toMatchObject({ ok: false, error: expect.stringContaining('仅支持文本') });
    expect(mail).toMatchObject({ ok: false, message: expect.stringContaining('仅支持文本') });
    expect(workers).toHaveLength(5);
    return job;
  } finally {
    for (const { res } of workers) if (!res.writableEnded) complete(res, 'End fixture.');
    server.closeAllConnections();
    server.close();
  }
}
