import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SkillComparison } from '../../src/renderer/src/components/settings/CapabilityManagementPane';
import { currentApiMock } from './helpers/api-mock';
import type { SkillConsolidationPreview } from '../../src/shared/capabilityManagement';

it('ignores a late preview for an earlier selected skill', async () => {
  const scope = { kind: 'global' } as const;
  const candidate = (id: string) => ({ skill: { id, name: 'same', hostOwned: false }, document: { filePath: `/${id}/SKILL.md`, body: id } });
  const initial = { scope, name: 'same', destination: '/target', candidates: [candidate('a'), candidate('b')], removePaths: [], linkPaths: [], fingerprint: 'initial' } as unknown as SkillConsolidationPreview;
  let finishA!: (value: SkillConsolidationPreview) => void;
  currentApiMock().override('capabilityManagement.previewSkillConsolidation', async (_scope, _name, id) => id === 'a'
    ? new Promise(resolve => { finishA = resolve; }) : { ...initial, selectedId: 'b', fingerprint: 'b' });
  render(<SkillComparison initial={initial} scope={scope} revision={1} active busy={false} onCancel={() => {}} onSave={async () => true}/>);
  fireEvent.click(screen.getByRole('radio', { name: /\/a\/SKILL.md/ }));
  await waitFor(() => expect(finishA).toBeDefined());
  fireEvent.click(screen.getByRole('radio', { name: /\/b\/SKILL.md/ }));
  await screen.findByRole('region', { name: '归并变更预览' });
  await act(async () => finishA({ ...initial, selectedId: 'a', fingerprint: 'a' }));
  expect(screen.getByRole('region', { name: '归并变更预览' })).toBeTruthy();
  expect((screen.getByRole('radio', { name: /\/b\/SKILL.md/ }) as HTMLInputElement).checked).toBe(true);
});
