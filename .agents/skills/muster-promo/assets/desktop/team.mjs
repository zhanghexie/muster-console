import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// The dispatcher and Worker indexes are used by the mail and canvas shots.
// Never infer a Worker's owner from the currently selected workspace.
export async function createTeam({ page, project, primary, stories, t, sleep }) {
  const works = [],
    workers = [];
  const tasks = [
    [t('冲突测试', 'Conflict tests'), t('收藏演出', 'Saved sets')],
    [t('步行路线', 'Walking routes'), t('无障碍入口', 'Accessible entry')],
    [t('检票回归', 'Check-in tests'), t('重复扫码', 'Repeat scans')],
  ];
  for (const [i, [label, icon, accent]] of stories.entries()) {
    let workspaceId = primary;
    if (i) {
      const dir = path.join(path.dirname(project), i === 1 ? 'venue-guide' : 'ticketing-api');
      fs.mkdirSync(dir, { recursive: true });
      workspaceId = await page.evaluate(
        async ([dir, name]) => {
          const r = await window.api.workspaces.open({
            name,
            roots: [{ id: 'app', path: dir }],
            defaultRootId: 'app',
            controlRootId: 'app',
          });
          if (!r.ok) throw Error('Could not open ' + name);
          return r.activeWorkspaceId;
        },
        [dir, label]
      );
      await sleep(380);
    }
    assert.ok(workspaceId && !works.includes(workspaceId), 'Expected distinct demo workspaces');
    works.push(workspaceId);
    for (const title of tasks[i]) {
      const id = await page.evaluate(
        async ({ workspaceId, title }) => {
          const s = await window.api.sessions.create({
            workspaceId,
            rootId: 'app',
            runtime: 'pi',
            name: title,
            force: true,
          });
          await window.api.agentSession.setMode(s.id, 'auto');
          return s.id;
        },
        { workspaceId, title }
      );
      assert.ok(id && !workers.includes(id), 'Expected a new Worker');
      workers.push(id);
    }
    await page.evaluate(
      ([id, icon, accent]) =>
        window.api.workspaces.update(id, { accent, avatar: 'builtin-workspace:' + icon }).then(() => null),
      [workspaceId, icon, accent]
    );
  }
  return { works, workers };
}
