import { useSyncExternalStore } from 'react';
import type { FeedbackSnapshot } from '../../shared/feedback';
import { isWebGateway } from './webGatewayEnvironment';

const empty = { value: null as FeedbackSnapshot | null, error: '' };
let state = empty;
let sequence = 0;
let unsubscribe: (() => void) | undefined;
const listeners = new Set<() => void>();

function publish(next: typeof state): void {
  state = next;
  listeners.forEach(listener => listener());
}

export async function refreshFeedbackSnapshot(): Promise<void> {
  if (isWebGateway()) return;
  const request = ++sequence;
  try {
    const value = await window.api.feedback.snapshot();
    if (sequence === request) publish({ value, error: '' });
  } catch (error) {
    if (sequence === request) publish({ ...state, error: error instanceof Error ? error.message : String(error) });
  }
}

export function updateFeedbackSnapshot(value: FeedbackSnapshot): void {
  ++sequence;
  publish({ value, error: '' });
}

function subscribe(listener: () => void): () => void {
  if (isWebGateway()) return () => {};
  listeners.add(listener);
  if (listeners.size === 1) {
    unsubscribe = window.api.on('feedback:changed', () => void refreshFeedbackSnapshot());
    void refreshFeedbackSnapshot();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      ++sequence;
      unsubscribe?.();
      unsubscribe = undefined;
      state = empty;
    }
  };
}

export function useFeedbackSnapshot(): typeof state {
  return useSyncExternalStore(subscribe, () => state);
}
