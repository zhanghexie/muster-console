import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildSync } from 'esbuild';
import { createTemporaryFixture } from './helpers/temporary-fixture.mjs';

await using fixture = createTemporaryFixture('muster-device-git-', { workspaceRoot: process.cwd() });
const output = path.join(fixture.path, 'git.mjs');
buildSync({
  stdin: { resolveDir: process.cwd(), contents: [
    ...['repository','coordinator','receiver','connection','preferences','protocol'].map(name => 'src/main/deviceDispatch/' + name),
    'src/main/git/worktreeCreatePlan', 'src/main/git/gitEnvironment', 'src/main/sessions/targets', 'src/main/sshWorkspace/profiles'
  ].map(file => "export * from './" + file + "'").join(';\n') },
  bundle: true, platform: 'node', format: 'esm', packages: 'external', outfile: output
});
const { originId, hasCommit, exportResult, importResult, checkout, prepareWorktreeGroup,
  assertPreparedWorktreeGroupCurrent, gitCommandEnvironment, gitCommandArgs, resolveSessionTarget, SshNotice } = await import(pathToFileURL(output));
const origin = originId('git@example.org:team/muster.git');
assert.ok(origin);
assert.equal(origin, originId('https://user:fake@example.org/team/muster/'));
assert.equal(origin, originId('ssh://git@EXAMPLE.ORG:22/team/muster.git'));
for (const other of ['example.org:fork/muster', 'example.com:team/muster', 'example.org:team/Muster',
  'ssh://git@example.org:2222/team/muster']) assert.notEqual(origin, originId(other));
for (const bad of ['../same', '/tmp/test', 'file:///a', 'D:\\repo', 'C:/repo', 'https://a/b?token=fake', 'https://a/../b']) assert.equal(originId(bad), undefined);
for (const platform of ['win32', 'darwin', 'linux']) {
  assert.deepEqual(gitCommandArgs(['bundle'], platform), platform === 'win32' ? ['-c', 'core.longpaths=true', 'bundle'] : ['bundle']);
}
const cwd = fixture.path, a = path.join(cwd, 'primary a'), b = path.join(cwd, 'second b');
const env = { ...gitCommandEnvironment(), GIT_CONFIG_GLOBAL: path.join(cwd, 'empty'), GIT_ALLOW_PROTOCOL: 'file',
  GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'b@example.test' };
const git = (dir, ...args) => execFileSync('git', gitCommandArgs(args), { cwd: dir, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git(cwd, 'init', '-b', 'main', a);
git(a, 'commit', '--allow-empty', '-m', 'baseline');
const base = git(a, 'rev-parse', 'HEAD');
git(cwd, 'clone', '--no-local', a, b);
git(a, 'remote', 'add', 'origin', 'git@example.org:team/muster.git');
git(b, 'remote', 'set-url', 'origin', 'https://example.org/team/muster.git');
git(b, 'checkout', '-b', 'another');
git(b, 'commit', '--allow-empty', '-m', 'private unrelated work');
const sourceHead = git(b, 'rev-parse', 'HEAD');
const config = dir => ({ defaultRuntime: 'pi', workspaces: [{ id: 'ws', name: 'Repo', path: dir,
  roots: [{ id: 'root', path: dir }], defaultCwd: { rootId: 'root', relativePath: '' } }], activeWorkspaceId: 'ws' });
const cfgA = config(a), cfgB = config(b);
const targetA = await resolveSessionTarget(cfgA, { workspaceId: 'ws' });
const targetB = await resolveSessionTarget(cfgB, { workspaceId: 'ws' });
const checkoutA = await checkout(targetA), checkoutB = await checkout(targetB);
assert.equal(checkoutA.origin, checkoutB.origin);
assert.notEqual(checkoutA.id, checkoutB.id);
await assert.rejects(checkout({ ...targetA, sourceKey: targetB.sourceKey }), SshNotice);
assert.equal(await hasCommit(b, base), true);
assert.equal(await hasCommit(a, sourceHead), false);
const plan = await prepareWorktreeGroup(b, 'device45678', [], cwd, 'pinned', base);
assert.equal(plan.main.baseCommit, base);
assert.equal(plan.main.kind, 'independent');
await assertPreparedWorktreeGroupCurrent(plan);
await assert.rejects(prepareWorktreeGroup(b, 'device45678', [], cwd, 'pinned', 'HEAD'));
function tree(root, name) {
  const task = path.join(cwd, name), branch = 'ao/' + name;
  git(root, 'worktree', 'add', '-b', branch, task, base);
  return { id: name, worktreePath: task, worktreeBranch: branch, sourceRoot: { path: root },
    worktreeGroups: { version: 1, primaryGroupId: name, groups: [{ id: name, path: task, branch, baseCommit: base, repos: [] }] } };
}
const client = tree(a, 'client'), peer = tree(b, 'peer');
const resultFile = path.join(peer.worktreePath, 'result.txt');
fs.writeFileSync(resultFile, 'initial result');
git(peer.worktreePath, 'add', 'result.txt');
git(peer.worktreePath, 'commit', '-m', 'task result');
fs.writeFileSync(path.join(peer.worktreePath, '.env'), 'untracked');
const result = await exportResult(peer, base, base);
assert.ok(result.dirty);
assert.ok(result.bundle);
const apply = data => importResult({}, () => client, base, data);
const dirtyFile = path.join(client.worktreePath, 'local.txt');
fs.writeFileSync(dirtyFile, 'do not overwrite');
await assert.rejects(apply(result));
fs.rmSync(dirtyFile);
await assert.rejects(apply({ ...result, head: sourceHead }));
await assert.rejects(apply({ ...result, bundle: 'invalid' }));
const ignored = path.join(client.worktreePath, 'result.txt');
fs.appendFileSync(path.join(a, '.git', 'info', 'exclude'), '\n/result.txt\n');
fs.writeFileSync(ignored, 'local setup');
assert.equal(git(client.worktreePath, 'status', '--porcelain'), '');
await assert.rejects(apply(result), 'fast-forward must not overwrite ignored local files');
assert.equal(fs.readFileSync(ignored, 'utf8'), 'local setup');
assert.equal(git(client.worktreePath, 'rev-parse', 'HEAD'), base);
fs.rmSync(ignored);
await apply(result);
assert.equal(git(client.worktreePath, 'rev-parse', 'HEAD'), result.head);
assert.equal(fs.existsSync(path.join(client.worktreePath, '.env')), false);
assert.equal(fs.readFileSync(path.join(client.worktreePath, 'result.txt'), 'utf8'), 'initial result');
assert.equal(git(a, 'rev-parse', 'HEAD'), base);
assert.equal(git(b, 'rev-parse', 'HEAD'), sourceHead);
assert.equal(await hasCommit(a, sourceHead), false);
await assert.rejects(apply(result));
git(peer.worktreePath, 'commit', '--allow-empty', '-m', 'follow-up');
await apply(await exportResult(peer, base, result.head));
assert.equal(git(client.worktreePath, 'rev-parse', 'HEAD'), git(peer.worktreePath, 'rev-parse', 'HEAD'));
git(client.worktreePath, 'switch', '-c', 'other');
await assert.rejects(apply(result));
console.log('ok  pinned device trees, origin identity, bounded commit handoff, independent checkouts and conflict safety');
const { DeviceDispatch, DeviceReceiver, DevicePreferences, DeviceOffline, deviceCaller, receiveDeviceCommand, DEVICE_ENDPOINT,
  deviceConnection } = await import(pathToFileURL(output));
const prefsA = new DevicePreferences(path.join(cwd, 'coordinator.json'));
const prefsB = new DevicePreferences(path.join(cwd, 'receiver.json'));
const workers = [], tasks = [], transcript = [], alerts = [];
let sends = 0, historyBusy = false, cancels = 0;
const host = {
  entries: new Map(),
  isBusy: () => historyBusy, isOpen: () => true,
  boardRequests: () => [],
  send: async (id, text, images, opts) => {
    sends++;
    const worker = workers.find(w => w.id === id);
    assert.equal(images, undefined);
    assert.equal(text, 'A delegated assignment');
    historyBusy = true;
    transcript.push({ id: opts.messageId, role: 'user', parts: [{ kind: 'text', text }] });
    transcript.push({ id: randomUUID(), role: 'assistant', parts: [{ kind: 'text', text: 'Done' }] });
    host.entries.set(id, { acknowledgedDeviceInput: opts.messageId });
    if (sends === 1) {
      fs.writeFileSync(path.join(worker.worktreePath, 'remote-unit.txt'), 'B computed this');
      git(worker.worktreePath, 'add', 'remote-unit.txt');
      git(worker.worktreePath, 'commit', '-m', 'isolated result');
      transcript.at(-1).finishedAt = Date.now();
      historyBusy = false;
    }
    return { ok: true };
  },
  abort: async () => { cancels++; historyBusy = false; transcript.at(-1).aborted = true; },
  getHistory: () => ({ busy: historyBusy, messages: transcript })
};
const ctxB = { config: { get: () => cfgB }, webAccess: { sshHosting: () => ({ enabled: true }) }, agentSessions: host,
  sessions: { list: () => workers, findDeviceWorker: job => workers.find(row => row.deviceWorker.job === job),
    isChatRuntime: id => id === 'pi', createTerminal: async options => {
    assert.deepEqual(receiver.startingJobs('ws'), [options.deviceWorker.job]);
    assert.deepEqual(receiver.startingJobs('another'), []);
    assert.equal(options.activate, false);
    assert.equal(options.isolate, true);
    assert.equal(options.deviceWorker.base, base);
    assert.equal(options.cwd, b);
    const row = { ...tree(b, 'remote-worker-' + workers.length), sourceRoot: options.capturedSource,
      workspaceId: 'ws', deviceWorker: options.deviceWorker, runtime: options.runtime };
    workers.push(row);
    return row;
  } } };
const ctxA = { config: { get: () => cfgA }, sessions: { list: () => tasks, get: id => tasks.find(w => w.id === id) },
  notify: { push: item => alerts.push(item) }, agentSessions: { isBusy: () => true } };
let availableSlots = 8, releases = 0;
const receiver = new DeviceReceiver(ctxB, prefsB, async (_, target, config) => {
  assert.equal(target.cwd, b);
  assert.equal(config.runtimeId, 'pi');
  return { config };
}, () => availableSlots, () => { releases++; });
const requests = [];
const server = http.createServer((req, res) => receiveDeviceCommand(req, res, () =>
  req.headers.authorization === 'Bearer test-ssh-ticket' && !req.headers.origin,
  async (input, authorized) => { requests.push(input); return receiver.handle(input, authorized); }));
server.listen(0, '127.0.0.1');
await once(server, 'listening');
fixture.defer(() => { server.closeAllConnections(); server.close(); });
const port = server.address().port;
const profileId = randomUUID();
const link = { record: { port, ticket: 'test-ssh-ticket' },
  transport: { forward: async p => { assert.equal(p, port); return net.connect(port, '127.0.0.1'); } } };
let online = true;
const devices = { list: () => ({ ok: true, profiles: [{ id: profileId, host: 'desk', username: 'user', port: 22, automatic: true }] }),
  invalidateDevice: (id, expected) => {
    assert.equal(id, profileId);
    assert.equal(expected, link);
    online = false;
  },
  device: id => online && id === profileId ? link : undefined };
const call = deviceCaller(devices);
const anonymous = await fetch('http://127.0.0.1:' + port + DEVICE_ENDPOINT, { method: 'POST', body: '{}' });
assert.equal(anonymous.status, 403);
const browser = await fetch('http://127.0.0.1:' + port + DEVICE_ENDPOINT, { method: 'POST', headers: {
  'content-type': 'application/json', origin: 'http://example.test', authorization: 'Bearer test-ssh-ticket' }, body: '{}' });
assert.equal(browser.status, 403);
let dropped = false;
const dispatch = ctxA.deviceDispatch = new DeviceDispatch(ctxA, devices, prefsA, async (id, input) => {
  const res = await call(id, input);
  if (input.action === 'start' && !dropped) { dropped = true; throw new DeviceOffline(); }
  return res;
}, receiver.handle, () => {}, () => 6, () => []);
const remoteSettings = ctxB.deviceDispatch = new DeviceDispatch(ctxB, { list: () => ({ ok: true, profiles: [] }) }, prefsB, call,
  receiver.handle, () => {}, () => 6, receiver.startingJobs);
const remote = await remoteSettings.overview('ws');
const overview = await dispatch.overview('ws');
assert.equal(remote.receive, 0);
assert.equal(dispatch.effectiveLimit('ws'), 6);
await assert.rejects(dispatch.change('ws', { action: 'limit', limit: 7 }));
await assert.rejects(dispatch.change('other', { action: 'limit', limit: 2 }));
await dispatch.change('ws', { action: 'limit', limit: 2 });
assert.equal(dispatch.effectiveLimit('ws'), 2);
assert.equal(dispatch.effectiveLimit('ws', 1), 1, 'never increase the original workspace limit');
assert.equal(dispatch.effectiveLimit('ws', 0), 2, 'can bound a workspace without an existing limit');
assert.equal((await dispatch.overview('ws', true)).localLimit, 2);
assert.equal(new DevicePreferences(path.join(cwd, 'coordinator.json')).read().local[0].limit, 2);
await dispatch.change('ws', { action: 'limit', limit: 0 });
assert.equal(dispatch.effectiveLimit('ws'), 6);
assert.equal(overview.devices[profileId].candidates.length, 1);
const target = overview.devices[profileId].candidates[0];
assert.equal(target.limit, 0);
assert.equal(target.path, b);
assert.equal(target.hasBase, true);
const grant = { action: 'share', source: overview.source, profileId, checkout: target.id, limit: 1 };
await assert.rejects(dispatch.change('ws', grant));
await remoteSettings.change('ws', { action: 'receive', source: remote.source, limit: 1 });
await assert.rejects(dispatch.change('ws', { ...grant, limit: 2 }));
await dispatch.change('ws', grant);
assert.equal((await dispatch.overview('ws')).devices[profileId].enabled, true);
assert.equal(dispatch.hasConnectedShare('ws'), true);
assert.equal(dispatch.hasConnectedShare('different'), false);
const task = { workspaceId: 'ws', task: 'A delegated assignment', capturedSource: targetA.sourceRoot, extensionMeta: { workerCompletionNotice: 'enabled' },
  capturedRoute: { candidates: [{ config: { runtimeId: 'pi', harnessId: 'pi', surface: 'gui' } }] }, isolate: true,
  isolationGroups: [{ rootId: 'root', relativePath: '', repoSet: [] }] };
for (const patch of [{ isolate: false }, { parentSessionId: 'child' }, { isolationGroups: [] }, { task: '' },
  { task: 'Use [@model:wr1.' + 'x'.repeat(32) + ':"Private"]' }, { task: 'x'.repeat(150001) },
  { capturedRoute: { candidates: [{ config: { ...task.capturedRoute.candidates[0].config, apiKey: 'local-only' } }] } },
  { capturedRoute: { candidates: [{ config: { ...task.capturedRoute.candidates[0].config, cliLaunchOptions: { model: 'local' } } }] } },
  { configurePermissions: true }, { extensionMeta: { workerCompletionNotice: 'enabled', deliveryRemote: '1' } },
  { attachments: [{}] }, { capturedRoute: { candidates: [{ config: { surface: 'cli' } }] } }]) {
  assert.equal(await dispatch.reserve({ ...task, ...patch }), undefined);
}
assert.ok(!requests.some(req => req.action === 'reserve'), 'unsupported local options must never cross the wire');
const testDirty = path.join(a, 'untracked');
fs.writeFileSync(testDirty, 'unrelated');
assert.equal(await dispatch.reserve(task), undefined);
assert.match((await dispatch.overview('ws')).message, /未提交/);
fs.rmSync(testDirty);
assert.equal((await dispatch.overview('ws')).message, undefined, 'the dirty reason clears when the checkout becomes clean');
cfgA.workspaces[0].roots.push({ id: 'other', path: b });
cfgA.workspaces[0].defaultRootId = 'other';
assert.equal(await dispatch.reserve(task), undefined, 'an earlier default root may not use an invisible grant');
cfgA.workspaces[0].roots.pop();
delete cfgA.workspaces[0].defaultRootId;
availableSlots = 0;
let busyReplies = 0;
assert.equal(await dispatch.reserve(task, undefined, () => { busyReplies++; }), undefined,
  'a busy receiver must not overbook its local worker limit');
assert.equal(busyReplies, 1, 'A must check for vacancies even if B was busy with another coordinator');
availableSlots = 1;
const two = await Promise.all([dispatch.reserve(task), dispatch.reserve(task)]);
assert.equal(two.filter(Boolean).length, 1, 'coordinator must reserve before concurrent calls');
const slot = two.find(Boolean);
assert.equal(sends, 0);
const reserve = requests.find(r => r.action === 'reserve' && r.job === slot.execution.job);
await assert.rejects(call(profileId, { ...reserve, config: { ...reserve.config, apiKey: 'secret' } }));
assert.equal((await call(profileId, { ...reserve, job: randomUUID() })).state, 'busy', 'another coordinator cannot overbook the target');
assert.ok(!JSON.stringify(requests).includes('test-ssh-ticket'));
assert.ok(!JSON.stringify(requests).includes('example.org'));
const local = { ...tree(a, 'task-' + slot.execution.job), id: slot.execution.job, sourceRoot: targetA.sourceRoot,
  workspaceId: 'ws', name: 'Device unit', runtime: 'pi', deviceExecution: slot.execution };
tasks.push(local);
const connection = deviceConnection(ctxA, local);
const events = connection.events[Symbol.asyncIterator]();
const authority = () => ({ forkIdentity: { userMessageId: randomUUID(), assistantMessageId: randomUUID() } });
const watchdog = setTimeout(() => { throw new Error('Timed out waiting for the device result'); }, 25_000);
fixture.defer(() => clearTimeout(watchdog));
await connection.send('A delegated assignment', undefined, undefined, authority());
slot.finish(true);
const seen = [];
for (;;) {
  const { value } = await events.next();
  seen.push(value);
  if (value.type === 'error' || value.type === 'turn-complete') break;
}
assert.deepEqual(seen.map(item => item.type), ['turn-started', 'text-delta', 'turn-complete'], JSON.stringify(seen));
assert.equal(seen[1].delta, 'Done');
assert.equal(alerts.length, 1, 'interruption reported');
assert.ok(requests.some(item => item.action === 'status'));
assert.equal(requests.filter(item => item.action === 'start').length, 1, 'no blind retry');
assert.equal(sends, 1);
assert.equal(releases, 1);
assert.deepEqual(receiver.startingJobs('ws'), []);
assert.equal(fs.readFileSync(path.join(local.worktreePath, 'remote-unit.txt'), 'utf8'), 'B computed this');
assert.equal(git(a, 'rev-parse', 'HEAD'), base);
assert.equal(git(b, 'rev-parse', 'HEAD'), sourceHead);
const first = requests.find(r => r.action === 'start');
assert.equal((await call(profileId, first)).state, 'finished');
assert.equal(sends, 1, 'repeated start returns existing receipt');
const expired = { ...first, turn: 'd'.repeat(64) };
const { job, checkout: peerId, base: startBase, turn } = expired;
assert.equal((await call(profileId, { action: 'abort', job, checkout: peerId, base: startBase, turn })).state, 'cancelled');
assert.equal((await call(profileId, expired)).state, 'cancelled', 'late start arriving after stop must not submit the turn');
assert.equal(sends, 1);
dispatch.assertAssignment('ws', local.deviceExecution);
await dispatch.change('ws', { ...grant, limit: 0 });
assert.throws(() => dispatch.assertAssignment('ws', local.deviceExecution));
assert.equal(await dispatch.reserve(task), undefined);
assert.equal((await dispatch.overview('ws')).devices[profileId].enabled, false);
await connection.send('A delegated assignment', undefined, undefined, authority());
assert.equal((await events.next()).value.type, 'turn-started');
const activeTurn = requests.filter(row => row.action === 'start').at(-1).turn;
host.entries.get(workers[0].id).acknowledgedDeviceInput = undefined;
assert.equal((await call(profileId, { action: 'status', job, checkout: peerId, base, turn: activeTurn })).state,
  'starting', 'a placeholder in the GUI history is not evidence that the model accepted an instruction');
assert.equal((await call(profileId, { action: 'result', job, checkout: peerId, base, turn: first.turn, from: base })).state,
  'failed', 'never attach commits from a newer task to an old result');
assert.equal((await call(profileId, { action: 'abort', job, checkout: peerId, base, turn: first.turn })).state, 'failed');
assert.equal(cancels, 0, 'a stale abort cannot stop another turn');
await connection.abort();
assert.equal(cancels, 1);
connection.close();
assert.equal(workers.length, 1);
assert.equal(sends, 2);
await remoteSettings.change('ws', { action: 'receive', source: remote.source, limit: 0 });
assert.equal((await call(profileId, { ...reserve, job: randomUUID() })).state, 'failed');
assert.equal(new DevicePreferences(path.join(cwd, 'receiver.json')).read().incoming.length, 0);
link.record.ticket = 'no-longer-valid';
await assert.rejects(call(profileId, reserve), DeviceOffline);
assert.equal(online, false, 'revoked ticket invalidates only its own connection');
await assert.rejects(call(profileId, reserve), DeviceOffline);
console.log('ok  desktop-only grants, capacity, two different branches, lost acknowledgement, result, follow-up and abort');
