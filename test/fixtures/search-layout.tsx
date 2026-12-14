/** Chromium fixture for search-layout-scenario.mjs. Use --target ".git-branch-pop". */
import { fixture } from '../../.agents/skills/ui-verification/assets/fixture-api';
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/src/i18n';
import { KeybindingProvider } from '../../src/renderer/src/keybindings/KeybindingHost';
import { StoreProvider } from '../../src/renderer/src/store';
import { applyTheme } from '../../src/renderer/src/theme';
import { builtinTheme } from '../../src/shared/theme';
import { QuickOpen } from '../../src/renderer/src/components/QuickOpen';
import { GitWorkspaceProvider } from '../../src/renderer/src/panels/gitpanel/GitWorkspaceScope';
import { GitBranchPopover } from '../../src/renderer/src/panels/GitBranchPopover';

const workspace = { id: 'ws', name: 'Demo', path: '/demo', openedAt: 1, rootsRevision: 1, roots: [{ id: 'a', path: '/demo' }] };
const workspaceList = async () => ({ workspaces: [workspace], activeWorkspaceId: workspace.id, locale: 'zh-CN' });
const rows = Array.from({ length: 42 }, (_, i) => 'report-' + i);
const hits = rows.map(path => ({ path, fileRef: { workspaceId: workspace.id, rootId: 'a', relativePath: path }, line: 1, preview: 'report record' }));
const control = Object.assign(fixture, { release: null as null | (() => void) });
window.api = Object.assign(Object.create(window.api), {
  config: { get: workspaceList }, workspaces: { list: workspaceList },
  git: { invokeScoped: async () => ({ current: 'main', local: rows.map(name => ({ name, ref: 'refs/heads/' + name })), remote: [] }) },
  fs: {
    cancelQuery: async () => ({ cancelled: true }),
    searchFiles: async (_id: string, { query }: { query: string }) => {
      if (query === 'rep') await new Promise<void>(resolve => { control.release = resolve; });
      return { items: query === 'none' ? [] : hits, roots: [], rootsRevision: 1 };
    }
  }
});
applyTheme(builtinTheme(new URLSearchParams(location.search).get('theme') === 'light' ? 'light' : 'dark')!);

function SearchLayout() {
  const [search, setSearch] = useState(false);
  return <StoreProvider><KeybindingProvider>
    {search ? <QuickOpen workspaceId="ws" mode="content" seq={1} onRequestMode={() => {}} onOpenSettings={() => {}} onClose={() => setSearch(false)} />
      : <GitWorkspaceProvider scope={{ workspaceId: 'ws', rootsRevision: 1 }}>
        <div style={{ position: 'absolute', left: 20, top: 20 }}>
          <GitBranchPopover open dirty={false} repoPath="/demo" currentBranch="main" onClose={() => setSearch(true)} onChanged={() => {}} />
        </div>
      </GitWorkspaceProvider>}
  </KeybindingProvider></StoreProvider>;
}

createRoot(document.getElementById('root')!).render(<SearchLayout />);
