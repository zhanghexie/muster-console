import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { removeWorkspaceFixture } from './helpers/workspace-fixture.mjs';

fs.mkdirSync('.tmp', { recursive: true });
const temp = fs.mkdtempSync(path.resolve('.tmp', 'cua-window-control-'));
const compile = createSharedCompiler(process.cwd(), path.join(temp, 'compiled'));
const load = name => import(pathToFileURL(compile(`main/desktop/${name}.ts`)));
const { createCuaDesktopBackend } = await load('cuaDesktopBackend');
const { createLinuxDesktopHost } = await load('linuxDesktopHost');
const { createLocalDesktopDeliverySelector } = await load('localDesktopDeliverySelector');
const { createIdempotentDesktopComposition } = await load('idempotentDesktopComposition');
const { MacSecureInputActiveError } = await load('runtime');

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a+X0AAAAASUVORK5CYII=';
const labels = { active: 'Active', stopping: 'Stopping', stop: 'Stop', unknown: 'Unknown', escape: 'Escape', escapeUnavailable: 'Use Stop' };

function fixture() {
  const calls = [], connections = [];
  const state = { x: 10, noFrame: false, noTree: false, malformed: false, dispatches: 0 };
  const createConnection = () => {
    const driver = { closed: false, async connect() {}, async close() { driver.closed = true; },
      async setValueDelivery() { return state.setValueDelivery ?? 'unavailable'; },
      async call(name, args) {
        assert.equal(driver.closed, false);
        calls.push({ name, args, driver });
        if (name === 'list_windows') {
          if (args.pid) state.onVerify?.();
          return { structuredContent: { windows: [{ pid: 42, window_id: 9001, is_on_screen: true,
            title: 'Example\u0000window', app_name: 'Fixture', bounds: { x: state.x, y: 0, width: 160, height: 100 } }] } };
        }
        if (name === 'get_window_state') {
          const position = state.flow ? state.position : 0;
          const token = state.flow ? 's0123456' + position : 's01234567';
          const labels = state.flow ? state.flow[position] : ['Button'];
          return {
          content: args.include_screenshot && !state.noFrame ? [{ type: 'image', mimeType: 'image/png', data: png }] : [],
          structuredContent: { pid: args.pid, window_id: args.window_id, elements_complete: !state.incomplete, snapshot_id: token,
            ...(!state.noTree ? { elements: labels.map((row, i) => ({ element_token: token + ':' + i,
              ...(typeof row === 'string' ? { label: row, role: 'button' } : row) })) } : {}),
            ...(args.include_screenshot && (state.noFrame ? { screenshot_frame_valid: false, screenshot_error: { code: 'surface_identity_unproven' } } : {
              capture_id: 'cua-private-image', screenshot_width: state.malformed ? 2 : 1, screenshot_height: 1 })) }
          };
        }
        assert.ok(['click', 'set_value'].includes(name));
        state.dispatches++;
        if (state.flow) state.position++;
        state.afterClick?.();
        return { structuredContent: { effect: 'confirmed' } };
      } };
    connections.push(driver);
    return driver;
  };
  const dispatcher = { async run(ctx, requestId, fingerprint, dispatch) {
    assert.equal(ctx.isCurrent(), true);
    assert.match(fingerprint, /^[a-f0-9]{64}$/);
    return { reply: { outcome: 'dispatched', value: await dispatch(ctx.signal), invocationId: requestId }, async acknowledge() {} };
  } };
  return { calls, connections, createConnection, dispatcher, state };
}

try {
  for (const [platform, env] of [['win32', {}], ['darwin', {}], ['linux', { DISPLAY: ':1' }],
    ['linux', { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1', DISPLAY: ':1' }]]) {
    const f = fixture(), lifetime = new AbortController();
    const actor = { sessionId: 'caller', taskId: 'task', turnId: 'turn', lifetimeSignal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted };
    const lease = { owner: actor.sessionId, turnId: actor.turnId, signal: lifetime.signal, isCurrent: actor.isCurrent };
    const backend = createCuaDesktopBackend({ ...f, env, platform, driverPath: () => assert.fail('private test connection should be used'),
      activity: { visibilityEpoch: () => 1, stop: async () => lifetime.abort() },
      selector: createLocalDesktopDeliverySelector(), reportStopError: error => assert.fail(error) });
    const bridge = backend.semanticControl();
    const choose = async () => {
      const list = await backend.windows.list(actor, 0, 8);
      assert.equal(list.windows[0].title, 'Example window');
      assert.doesNotMatch(JSON.stringify(list), /9001|"pid"/);
      return list.windows[0].windowId;
    };
    const windowId = await choose();
    assert.throws(() => backend.windows.resolve({ ...actor, turnId: 'other' }, windowId), /expired/);
    const observation = await bridge.observe(actor, lease, undefined, windowId, undefined, true);
    assert.equal(observation.image.width, 1);
    assert.equal(observation.elements[0].label, 'Button');
    assert.doesNotMatch(JSON.stringify(observation), /cua-private-image|9001|s01234567/);
    const request = { snapshotId: observation.snapshotId, requestId: 'click-1', action: 'click', point: { x: 0, y: 0, count: 2 } };
    const receipt = await bridge.act(actor, lease, undefined, windowId, request);
    assert.equal(receipt.outcome, 'dispatched');
    assert.deepEqual(await bridge.act(actor, lease, undefined, windowId, request), receipt);
    await assert.rejects(() => bridge.act(actor, lease, undefined, windowId, { ...request, requestId: 'new-id' }), /already used/);
    assert.equal(f.state.dispatches, 1);
    const [read, click] = f.calls.filter(call => ['get_window_state', 'click'].includes(call.name));
    assert.equal(f.calls.filter(call => call.name === 'get_window_state').length, 1, 'the act path does not grab new pixels');
    assert.equal(click.driver, read.driver);
    assert.equal(click.args.session, read.args.session);
    assert.equal(click.args.capture_id, 'cua-private-image');
    assert.equal(click.args.delivery_mode, 'foreground');
    assert.equal(click.args.count, 2);
    assert.equal(read.args.include_accessibility_tree, true);

    const moved = await bridge.observe(actor, lease, undefined, windowId, undefined, true);
    f.state.x++;
    await assert.rejects(() => bridge.act(actor, lease, undefined, windowId, { ...request, snapshotId: moved.snapshotId }), /changed/);
    assert.equal(f.state.dispatches, 1);
    const currentWindow = await choose();
    const steps = [
      { action: 'click', target: { label: 'Settings' }, expect: { label: 'Apply' } },
      { action: 'click', target: { label: 'Apply', role: 'button' }, expect: { label: 'Saved' } }
    ];
    const sequence = async (id, plan) => {
      const first = await bridge.observe(actor, lease, undefined, currentWindow);
      return bridge.act(actor, lease, undefined, currentWindow,
        { action: 'sequence', snapshotId: first.snapshotId, requestId: id, steps: plan });
    };
    f.state.flow = [['Settings'], ['Apply'], ['Saved']];
    f.state.position = 0;
    const start = f.calls.length;
    const completed = await sequence('sequence-1', steps);
    assert.equal(completed.outcome, 'dispatched');
    assert.equal(completed.ok, true);
    assert.equal(completed.sequence.dispatchedSteps, 2);
    assert.equal(completed.sequence.verifiedSteps, 2);
    assert.deepEqual(completed.sequence.observation.controls, [{ label: 'Saved', role: 'button' }]);
    const flow = f.calls.slice(start).filter(call => ['get_window_state', 'click'].includes(call.name));
    assert.deepEqual(flow.map(call => call.name), ['get_window_state', 'click', 'get_window_state', 'click', 'get_window_state']);
    assert.ok(flow.every(call => call.driver === flow[0].driver && call.args.session === flow[0].args.session));
    assert.deepEqual(flow.filter(call => call.name === 'click').map(call => [call.args.element_token, call.args.delivery_mode]),
      [['s01234560:0', 'background'], ['s01234561:0', 'background']]);
    f.state.position = 0;
    const stopped = await sequence('sequence-2', [{ ...steps[0], expect: { label: 'Never rendered' } }, steps[1]]);
    assert.deepEqual([stopped.ok, stopped.sequence.dispatchedSteps, stopped.sequence.stoppedAt, stopped.sequence.reason],
      [false, 1, 1, 'expectation_not_met']);
    f.state.position = 0;
    f.state.flow[0] = ['Settings', 'Settings'];
    const ambiguous = await sequence('sequence-3', steps);
    assert.equal(ambiguous.sequence.reason, 'target_ambiguous');
    assert.equal(ambiguous.sequence.dispatchedSteps, 0);
    f.state.incomplete = true;
    const incomplete = await sequence('sequence-4', steps);
    assert.equal(incomplete.sequence.reason, 'tree_incomplete');
    f.state.incomplete = false;
    f.state.position = 0;
    f.state.flow = [[{ label: 'Title', role: 'edit', value: 'Draft', actions: ['set_value'] }], ['Saved']];
    const setTitle = [{ action: 'set_value', target: { label: 'Title', role: 'edit' }, value: 'Completed', expect: { label: 'Saved' } }];
    const unavailable = await sequence('sequence-5', setTitle);
    assert.equal(unavailable.sequence.reason, 'action_unavailable');
    f.state.setValueDelivery = 'mode-parameter';
    const set = await sequence('sequence-6', setTitle);
    assert.equal(set.sequence.verifiedSteps, 1);
    const change = f.calls.findLast(call => call.name === 'set_value');
    assert.deepEqual([change.args.value, change.args.delivery_mode], ['Completed', 'background']);
    const labels = Array.from({ length: 9 }, (_, index) => 'Phase ' + index);
    f.state.position = 0;
    f.state.flow = labels.map(label => [label]);
    const longSequence = await sequence('sequence-8-steps', labels.slice(0, -1).map((label, index) => ({
      action: 'click', target: { label }, expect: { label: labels[index + 1] }
    })));
    assert.deepEqual([longSequence.ok, longSequence.sequence.requestedSteps, longSequence.sequence.verifiedSteps,
      longSequence.sequence.dispatchedSteps, longSequence.sequence.stoppedAt], [true, 8, 8, 8, null]);
    delete f.state.flow;
    f.state.noFrame = true;
    await assert.rejects(() => bridge.observe(actor, lease, undefined, currentWindow, undefined, true), { code: 'window_capture_unavailable' });
    const semantic = await bridge.observe(actor, lease, undefined, currentWindow);
    assert.equal(semantic.elements.length, 1, 'a missing frame can still have a usable tree');
    f.state.noFrame = false;
    f.state.malformed = true;
    await assert.rejects(() => bridge.observe(actor, lease, undefined, currentWindow, undefined, true), { code: 'invalid_driver_response' });
    f.state.malformed = false;
    f.state.noTree = true;
    const live = await bridge.observe(actor, lease, undefined, currentWindow, undefined, true);
    assert.equal(live.treeAvailable, false);
    assert.ok(live.image.png.length, 'a validated capture can still be used when the tree is unavailable');
    lifetime.abort();
    await backend.stop();
    await assert.rejects(() => bridge.act(actor, lease, undefined, currentWindow, { ...request, snapshotId: live.snapshotId }));
    await backend.close();
    assert.ok(f.connections.every(connection => connection.closed));
  }

  const f = fixture(), lifetime = new AbortController();
  const actor = { sessionId: 'mac-owner', taskId: 'mac-task', turnId: 'turn', lifetimeSignal: lifetime.signal, isCurrent: () => !lifetime.signal.aborted };
  const lease = { owner: actor.sessionId, turnId: actor.turnId, signal: lifetime.signal, isCurrent: actor.isCurrent };
  const composition = createIdempotentDesktopComposition(path.join(temp, 'secure-input-receipts'));
  let secureInput = false;
  const backend = createCuaDesktopBackend({ ...f, platform: 'darwin', dispatcher: composition.dispatcher,
    assertInputAllowed: () => { if (secureInput) throw new MacSecureInputActiveError(); },
    driverPath: () => assert.fail('private test connection should be used'),
    activity: { visibilityEpoch: () => 1, stop: async () => assert.fail('protected input refusal has a known outcome') },
    selector: createLocalDesktopDeliverySelector(), reportStopError: error => assert.fail(error) });
  try {
    const windowId = (await backend.windows.list(actor, 0, 8)).windows[0].windowId;
    const bridge = backend.semanticControl();
    const observation = await bridge.observe(actor, lease, undefined, windowId, undefined, true);
    const request = { snapshotId: observation.snapshotId, requestId: 'secure-click', action: 'click', point: { x: 0, y: 0, count: 1 } };
    f.state.onVerify = () => { secureInput = true; };
    await assert.rejects(() => bridge.act(actor, lease, undefined, windowId, request), error => error instanceof MacSecureInputActiveError);
    assert.equal(f.state.dispatches, 0);
    f.state.onVerify = undefined;
    secureInput = false;
    const fresh = await bridge.observe(actor, lease, undefined, windowId, undefined, true);
    assert.equal((await bridge.act(actor, lease, undefined, windowId, { ...request, snapshotId: fresh.snapshotId })).outcome, 'dispatched',
      'a proven pre-dispatch pause does not reserve the request ID');
    assert.equal(f.state.dispatches, 1);
    f.state.flow = [['First'], ['Second'], ['Done']];
    f.state.position = 0;
    f.state.afterClick = () => { secureInput = true; };
    const steps = [
      { action: 'click', target: { label: 'First' }, expect: { label: 'Second' } },
      { action: 'click', target: { label: 'Second' }, expect: { label: 'Done' } }
    ];
    const applySequence = async plan => {
      const initial = await bridge.observe(actor, lease, undefined, windowId);
      return bridge.act(actor, lease, undefined, windowId,
        { snapshotId: initial.snapshotId, requestId: 'secure-sequence', action: 'sequence', steps: plan });
    };
    const stopped = await applySequence(steps);
    assert.equal(stopped.outcome, 'dispatched');
    assert.equal(stopped.sequence.dispatchedSteps, 1);
    assert.equal(stopped.sequence.actionCode, 'secure_input_active');
    secureInput = false;
    const replay = await applySequence(steps);
    assert.deepEqual(replay, stopped, 'the partial receipt survives a fresh snapshot and blocks repeated input');
    assert.equal(f.state.dispatches, 2);
  } finally { await backend.close(); await composition.close(); }

  for (const [env, expectEscape] of [[{ DISPLAY: ':20', XDG_SESSION_TYPE: 'x11' }, true],
    [{ DISPLAY: ':20', XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0' }, false]]) {
    const f = fixture();
    let monitors = 0, stop;
    const host = createLinuxDesktopHost({ ...f, env, labels, composition: { dispatcher: f.dispatcher, async close() {} }, driverPath: () => assert.fail(),
      reportStopError: error => assert.fail(error), createIndicator(onStop) { stop = onStop; return { async show() {}, close() {} }; },
      createEscapeMonitor() { monitors++; return { async start() {}, async stop() {} }; } });
    host.desktopTurns().begin('owner', 'turn', () => true);
    await host.desktopTurns().use('owner', 'turn', 'Fixture', async (signal, lease) => {
      const actor = { sessionId: 'owner', turnId: 'turn', lifetimeSignal: lease.signal, isCurrent: () => lease.isCurrent() };
      assert.ok((await host.desktopWindowList().list(actor, 0, 8, signal)).windows.length);
    }, false);
    assert.equal(monitors, Number(expectEscape));
    await stop();
    await host.close();
    assert.ok(f.connections.every(connection => connection.closed));
  }
  assert.throws(() => createLinuxDesktopHost({ env: { XDG_SESSION_TYPE: 'x11', WAYLAND_DISPLAY: 'wayland-0' } }), /X11 or native Wayland/);
  console.log('Cua window control: the same screenshot-bound click and refusal cases passed for Windows, macOS, X11 and Wayland simulations');
} finally { removeWorkspaceFixture(temp, 'cua-window-control-'); }
