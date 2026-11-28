import React, { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { GitDetailTopBar } from '../../src/renderer/src/panels/gitpanel/GitDetailTopBar';
import { GitWorkspaceProvider } from '../../src/renderer/src/panels/gitpanel/GitWorkspaceScope';
import { currentApiMock } from './helpers/api-mock';

function BranchToolbar(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <GitWorkspaceProvider scope={{ workspaceId: 'workspace', rootsRevision: 0 }}>
      <GitDetailTopBar
        branchPopOpen={open}
        setBranchPopOpen={setOpen}
        status={{ branch: 'main', tracking: null, ahead: 0, behind: 0, files: [] }}
        selectedSummary={null}
        selectedPath="/workspace/repo"
        busy={false}
        refreshStatus={vi.fn(async () => {})}
        refreshList={vi.fn(async () => {})}
        commitSelectedPath={vi.fn()}
        detailTab="work"
        setDetailTab={vi.fn()}
        runAction={vi.fn(async () => {})}
        selectedIsWorktree={false}
        prDetecting={false}
        openPrFlow={vi.fn()}
      />
      <button type="button">外部按钮</button>
    </GitWorkspaceProvider>
  );
}

it('点击当前分支按钮开合菜单，点击菜单外部仍可收起', async () => {
  const api = currentApiMock();
  api.override('git.invokeScoped', async () => ({
    current: 'main', local: [{ name: 'main', ref: 'refs/heads/main', current: true }], remote: []
  }));
  const user = userEvent.setup();
  render(<BranchToolbar />);
  const trigger = screen.getByRole('button', { name: '切换分支 · main' });
  const branchLabel = screen.getByTitle('main');

  await user.click(branchLabel);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  const search = await screen.findByPlaceholderText('搜索本地分支…');
  await user.click(search);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');

  await user.click(branchLabel);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');

  await user.click(branchLabel);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  await user.click(screen.getByRole('button', { name: '外部按钮' }));
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});
