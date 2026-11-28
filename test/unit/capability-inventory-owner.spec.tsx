import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { useCapabilityInventory } from '../../src/renderer/src/hooks/useCapabilityInventory';
import { currentApiMock } from './helpers/api-mock';
import type { SkillManagementSnapshot } from '../../src/shared/capabilityManagement';

it('discards an old scope inventory when the workspace changes', async () => {
  let finish!: (value: SkillManagementSnapshot) => void;
  const api = currentApiMock();
  api.override('capabilityManagement.skillsList', scope => scope.kind === 'project' && scope.projectPath === '/old'
    ? new Promise(resolve => { finish = resolve; })
    : Promise.resolve({ scope, revision: 2, skills: [], directories: [], conflicts: [], errors: [] }));
  api.override('capabilityManagement.mcpList', async () => ({ enabled: true, servers: [] }));
  function Probe({ path }: { path: string }) {
    const value = useCapabilityInventory(`project:${path}`, { kind: 'project', projectPath: path }, path, true, 'skills');
    return <div>{value.skills?.revision ?? 'loading'}</div>;
  }
  const view = render(<Probe path="/old"/>);
  await waitFor(() => expect(finish).toBeDefined());
  view.rerender(<Probe path="/new"/>);
  await screen.findByText('2');
  await act(async () => finish({ scope: { kind: 'project', projectPath: '/old' }, revision: 1, skills: [], directories: [], conflicts: [], errors: [] }));
  expect(screen.getByText('2')).toBeTruthy();
});
