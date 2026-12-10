import { setTimeout as delay } from 'node:timers/promises';
import type { CuaSemanticSession } from './cuaSemanticSession';
import { PreDispatchFailure } from './preDispatchFailure';
import { MacSecureInputActiveError } from './runtime';

type Control = { label: string; role?: string };
type Expectation = Control & { state?: 'present' | 'absent' | 'selected' | 'unselected' };
export type CuaWindowSequenceStep = {
  target: Control;
  expect?: Expectation;
} & ({ action: 'click' } | { action: 'set_value'; value: string });

type Page = ReturnType<CuaSemanticSession['page']>;
type Element = Page['elements'][number];
type StopReason = 'tree_unavailable' | 'tree_incomplete' | 'target_not_found' | 'target_ambiguous' |
  'target_disabled' | 'action_unavailable' | 'action_refused' | 'expectation_not_met';
type Observation = { complete: boolean; controlsOmitted: number;
  controls: Array<Control & { enabled?: boolean; selected?: boolean }> };

export type CuaWindowSequenceEffect = {
  ok: boolean;
  delivery: 'unknown';
  effect: 'unverifiable' | 'not_applied';
  verification: 'per_step';
  sequence: {
    requestedSteps: number;
    dispatchedSteps: number;
    verifiedSteps: number;
    stoppedAt: number | null;
    reason?: StopReason;
    actionCode?: string;
    observation: Observation;
  };
};

function matches(element: Element, control: Control): boolean {
  return element.label === control.label && (control.role === undefined || element.role === control.role);
}

function expectationMet(elements: Element[], expect: Expectation): boolean {
  const found = elements.filter(element => matches(element, expect));
  if (expect.state === 'absent') return found.length === 0 &&
    !elements.some(element => element.labelRedacted && (expect.role === undefined || expect.role === element.role));
  if (found.length !== 1) return false;
  if (expect.state === 'selected' || expect.state === 'unselected') {
    return found[0].selected === (expect.state === 'selected');
  }
  return true;
}

function readTree(session: CuaSemanticSession, first: Page) {
  const elements = [...first.elements];
  let page = first;
  while (page.nextOffset !== null) {
    page = session.page(first.snapshotId, page.nextOffset);
    elements.push(...page.elements);
  }
  return { snapshotId: first.snapshotId, elements, complete: page.complete, available: first.treeAvailable };
}

/** Run inside a single persisted action. Every input consumes a fresh observation. */
export async function runCuaWindowSequence(
  session: CuaSemanticSession,
  initial: Page,
  steps: readonly CuaWindowSequenceStep[],
  signal: AbortSignal,
  verifyWindow: () => Promise<void>,
  assertInputAllowed?: () => void
): Promise<CuaWindowSequenceEffect> {
  let tree = readTree(session, initial);
  let dispatchedSteps = 0;
  let verifiedSteps = 0;
  const result = (stoppedAt: number | null, reason?: StopReason, actionCode?: string): CuaWindowSequenceEffect => {
    const labeled = tree.elements.filter(element => element.label);
    const controls: Observation['controls'] = [];
    let remaining = 6000;
    for (const element of labeled.slice(0, 20)) {
      const control = {
        label: element.label!,
        ...(element.role ? { role: element.role } : {}),
        ...(element.enabled !== undefined ? { enabled: element.enabled } : {}),
        ...(element.selected !== undefined ? { selected: element.selected } : {})
      };
      remaining -= JSON.stringify(control).length + 1;
      if (remaining < 0) break;
      controls.push(control);
    }
    return {
      ok: stoppedAt === null, delivery: 'unknown',
      effect: dispatchedSteps ? 'unverifiable' : 'not_applied', verification: 'per_step',
      sequence: { requestedSteps: steps.length, dispatchedSteps, verifiedSteps, stoppedAt,
        ...(reason ? { reason } : {}), ...(actionCode ? { actionCode } : {}),
        observation: { complete: tree.complete, controlsOmitted: labeled.length - controls.length, controls } }
    };
  };
  const refresh = async () => {
    tree = readTree(session, await session.observe(signal));
    await verifyWindow();
  };
  for (const [index, step] of steps.entries()) {
    signal.throwIfAborted();
    const number = index + 1;
    if (!tree.available) return result(number, 'tree_unavailable');
    if (!tree.complete) return result(number, 'tree_incomplete');
    const found = tree.elements.filter(element => matches(element, step.target));
    if (!found.length) return result(number, 'target_not_found');
    if (found.length !== 1) return result(number, 'target_ambiguous');
    const [element] = found;
    if (element.enabled === false) return result(number, 'target_disabled');
    if (!element.ref || (step.action === 'set_value' && !element.actions.some(action => /^set[_\s-]?value$/i.test(action)))) {
      return result(number, 'action_unavailable');
    }
    await verifyWindow();
    try { assertInputAllowed?.(); }
    catch (error) {
      if (error instanceof MacSecureInputActiveError) return result(number, 'action_refused', 'secure_input_active');
      // The per-step guard cannot certify that earlier native actions were never entered.
      if (error instanceof PreDispatchFailure) throw new Error('Desktop input became unavailable during the sequence', { cause: error });
      throw error;
    }
    const effect = await session.act(tree.snapshotId, element.ref, step.action,
      step.action === 'set_value' ? step.value : undefined, signal, 'background');
    if (effect.ok) dispatchedSteps++;
    await refresh();
    if (!effect.ok) return result(number, 'action_refused', effect.code);
    if (step.expect) {
      const met = () => tree.complete && expectationMet(tree.elements, step.expect!);
      for (let attempt = 0; attempt < 2 && !met(); attempt++) {
        await delay(150, undefined, { signal });
        await refresh();
      }
      if (!met()) return result(number, 'expectation_not_met');
      verifiedSteps++;
    } else {
      if (!tree.available) return result(number, 'tree_unavailable');
      if (!tree.complete) return result(number, 'tree_incomplete');
    }
  }
  return result(null);
}
