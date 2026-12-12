// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { SessionPersister } from '../../../src/main/sessions/persister';
import type { SessionMeta } from '../../../src/shared/types';

vi.stubGlobal('window', globalThis);

it.each(['success', 'archived', 'disk failure'])('publishes only a durable session patch (%s)', async outcome => {
  const session = { id: 'a', name: 'old', archived: false } as SessionMeta;
  const other = { id: 'b', name: 'other' } as SessionMeta;
  const saveSessions = vi.fn();
  const committed = vi.fn(() => expect(session.name).toBe('new'));
  const persister = new SessionPersister({
    saveSessions,
    async saveSessionsStrict(snapshot, commit) {
      if (outcome === 'archived') session.archived = true;
      const rows = snapshot();
      expect(rows[0].name).toBe('new');
      expect(rows[1]).toBe(other);
      expect(session.name).toBe('old');
      if (outcome === 'disk failure') throw new Error('disk failure');
      commit?.();
    }
  }, () => [session, other]);
  const write = persister.commitChanges(session, { name: 'new' }, () => {
    if (session.archived) throw new Error('archived');
  }, committed);
  if (outcome === 'success') {
    await write;
    expect(committed).toHaveBeenCalledOnce();
    expect(saveSessions).not.toHaveBeenCalled();
  } else {
    await expect(write).rejects.toThrow(outcome);
    expect(committed).not.toHaveBeenCalled();
    expect(session.name).toBe('old');
    expect(saveSessions).toHaveBeenCalledWith([session, other]);
  }
});

it('uses the same visible rows for ordinary and validated writes, including changes computed during validation', async () => {
  const session = { id: 'a', configurePermissions: false } as SessionMeta;
  const hidden = { id: 'b', hidden: true } as SessionMeta;
  const shell = { id: 'c', launchKind: 'shell' } as SessionMeta;
  const changes: Partial<SessionMeta> = {};
  const saveSessions = vi.fn();
  const persister = new SessionPersister({
    saveSessions,
    async saveSessionsStrict(snapshot, commit) {
      expect(snapshot()).toEqual([{ id: 'a', configurePermissions: true }]);
      expect(session.configurePermissions).toBe(false);
      commit?.();
    }
  }, () => [hidden, session, shell]);
  await persister.commitChanges(session, changes, () => { changes.configurePermissions = true; });
  expect(session.configurePermissions).toBe(true);
  persister.flush();
  expect(saveSessions).toHaveBeenCalledWith([session]);
});
