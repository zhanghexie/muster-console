import { readRightPanelState } from '../../rightPanelState';
import { composerObjectCandidates, type ComposerObjectCandidateSource } from './composerObjectCandidates';

/** Called when querying the existing Composer menu. No subscription, cache or disk state. */
export function readComposerObjectCandidates(source: Omit<ComposerObjectCandidateSource, 'panel'>, query = '') {
  let panel: ComposerObjectCandidateSource['panel'] = null;
  try { panel = readRightPanelState(source.workspaceId); } catch { /* Unhydrated/ambiguous surfaces offer sessions only. */ }
  return composerObjectCandidates({ ...source, panel }, query);
}
