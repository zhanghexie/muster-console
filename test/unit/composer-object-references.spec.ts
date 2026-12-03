import { describe, expect, it } from 'vitest';
import { composerObjectReferences, encodeComposerObjectReference, expandComposerObjectReferences, parseComposerObjectReference } from '../../src/shared/composerObjectReferences';
import { composerObjectCandidates, isComposerObjectReferenceCurrent } from '../../src/renderer/src/components/agentComposer/composerObjectCandidates';
import type { ComposerObjectCandidateSource } from '../../src/renderer/src/components/agentComposer/composerObjectCandidates';
import type { ComposerObjectReference } from '../../src/shared/composerObjectReferences';

const reference: ComposerObjectReference = { kind: 'session', workspaceId: 'w', sessionId: 's', title: '构建 ] 批注1' };
const source: ComposerObjectCandidateSource = {
  workspaceId: 'w', canReadSessions: true, canReadTabs: true,
  sessions: [
    { id: 's', workspaceId: 'w', name: '构建', type: 'terminal', createdAt: 1 },
    { id: 'foreign', workspaceId: 'other', name: '外区', type: 'terminal', createdAt: 2 },
    { id: 'hidden', workspaceId: 'w', name: '内部', type: 'terminal', createdAt: 3, hidden: true },
    { id: 'archived', workspaceId: 'w', name: '归档', type: 'terminal', createdAt: 4, archived: true }
  ],
  panel: { workspaceId: 'w', sessionId: 's', selectedTabId: null, editors: [], tabs: [
    { id: 'web', pinned: false, origin: 'user', content: { kind: 'web', browserId: 'b', url: 'https://example.com/a', title: '报告' } },
    { id: 'session', pinned: false, origin: 'user', content: { kind: 'session', sessionId: 's', title: '构建' } }
  ] }
};
describe('Composer typed object references', () => {
  it('restores self-contained identity without cache and keeps malformed tokens literal', () => {
    const token = encodeComposerObjectReference(reference);
    expect(composerObjectReferences(`a ${token} z`)).toEqual([{ start: 2, end: 2 + token.length, reference }]);
    expect(composerObjectReferences('[@object:%bad]')).toEqual([]);
    expect(expandComposerObjectReferences(token)).toContain('sessions.observe');
    expect(parseComposerObjectReference({ ...reference, body: 'secret' })).toEqual(reference);
  });
  it('keeps current-workspace visible sessions, deduplicates tab sessions and supports explicit archives', () => {
    const all = composerObjectCandidates(source);
    expect(all.filter(c => c.kind === 'session').map(c => c.id)).toEqual(['session:s']);
    expect(all.find(c => c.id === 'session:s')?.secondary).toContain('终端输出');
    expect(composerObjectCandidates({ ...source, includeArchived: true }).some(c => c.id === 'session:archived')).toBe(true);
    expect(composerObjectCandidates(source, '报告').map(c => c.id)).toEqual(['tab:web']);
  });
  it('rejects closed, navigated, cross-workspace and capability-limited references', () => {
    const web = composerObjectCandidates(source).find(c => c.id === 'tab:web')!.reference!;
    expect(isComposerObjectReferenceCurrent(web, source)).toBe(true);
    const changed = { ...source, panel: { ...source.panel!, tabs: [{ ...source.panel!.tabs[0], content: { kind: 'web' as const, browserId: 'b', url: 'https://example.com/b', title: '报告' } }] } };
    expect(isComposerObjectReferenceCurrent(web, changed)).toBe(false);
    expect(isComposerObjectReferenceCurrent(web, { ...source, canReadTabs: false })).toBe(false);
    expect(isComposerObjectReferenceCurrent(reference, { ...source, workspaceId: 'other' })).toBe(false);
    expect(composerObjectCandidates({ ...source, canReadSessions: false }).find(c => c.id === 'session:s')?.disabledReason).toBeTruthy();
  });
  it('rejects executable URL schemes and invalid identity fields', () => {
    expect(parseComposerObjectReference({ kind: 'open-tab', workspaceId: 'w', tabId: 't', title: 'x', target: { kind: 'web', browserId: 'b', url: 'javascript:alert(1)' } })).toBeNull();
    expect(parseComposerObjectReference({ ...reference, sessionId: '' })).toBeNull();
  });
});
