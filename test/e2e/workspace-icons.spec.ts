import { test, expect, _electron, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

test('工作区图标、隔离设置和个人符号保存后可跨重启恢复', async () => {
  const project = path.resolve(__dirname, '../..');
  const cwd = fs.mkdtempSync(path.join(project, '.tmp', 'workspace-icons-e2e-'));
  const userData = path.join(cwd, '.dev-sandbox/userData'); fs.mkdirSync(userData, { recursive: true });
  const legacy = path.join(cwd, 'legacy'), source = path.join(cwd, 'source');
  fs.mkdirSync(legacy); fs.mkdirSync(source);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ locale:'zh-CN',themeId:'dark',workspace:legacy,
    activeWorkspaceId:'legacy',workspaces:[{id:'legacy',name:'Legacy emoji',path:legacy,avatar:'😺'}],
    userAvatar: { kind: 'emoji', value: 'scout', displayName: '我自己的名字' },
    mcp:{enabled:false,servers:[]} }));
  const env: Record<string,string> = Object.fromEntries(Object.entries(process.env).filter((e): e is [string,string] => typeof e[1] === 'string'));
  for (const key of ['ELECTRON_RUN_AS_NODE','ELECTRON_RENDERER_URL','MUSTER_NO_SANDBOX','MUSTER_DEVTOOLS_PORT','MUSTER_WEB_PORT']) delete env[key];
  env.MUSTER_SANDBOX='1'; env.MUSTER_INSTANCE_ID=path.basename(cwd);
  const launch = () => _electron.launch({executablePath:require('electron'),args:[project,'--disable-gpu'],cwd,env});
  const openAvatarSettings = async (page: Page) => {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.locator('.settings-nav-item').filter({ hasText: '外观' }).click();
    const section = page.locator('.user-avatar-settings');
    await section.scrollIntoViewIfNeeded();
    return section;
  };
  const expectedAvatar = { kind: 'builtin', value: 'courier', displayName: '我自己的名字' };
  let app = await launch();
  try {
    let win = await app.firstWindow(); await win.locator('.app-shell').waitFor({timeout:60_000});
    await app.evaluate(({dialog},source) => { dialog.showOpenDialog = async () => ({canceled:false,filePaths:[source]}); }, source);
    // Native hover can be lost when another Windows app takes focus. Activate the
    // existing entry only; all icon, save, edit and restart actions below use real UI/IPC.
    // This test does not claim to verify the workspace header hover affordance.
    await win.getByTitle('新建工作区',{exact:true}).evaluate((button:HTMLButtonElement)=>button.click());
    const create = win.getByRole('dialog',{name:'新建工作区'});
    await create.getByRole('button',{name:'添加文件夹',exact:true}).click();
    await create.getByRole('textbox',{name:'工作区名称',exact:true}).fill('Workspace icon test');
    await expect(create.getByRole('button',{name:'更换头像'}).locator('img')).toHaveAttribute('src',/development-[\w-]+\.webp$/);
    await create.getByRole('button',{name:'更换头像'}).click();
    await expect(create.getByRole('option')).toHaveCount(36);
    await expect(create.getByPlaceholder('自定义 emoji')).toHaveCount(0);
    await expect(create.getByRole('button',{name:'用 emoji'})).toHaveCount(0);
    await create.getByRole('option',{name:'通用游戏',exact:true}).click();
    await expect(create.getByRole('option',{name:'通用游戏',exact:true})).toHaveAttribute('aria-selected','true');
    await expect.poll(() => create.locator('[role=option] img').evaluateAll(imgs => imgs.every(img => (img as HTMLImageElement).naturalWidth === 256))).toBe(true);
    await create.screenshot({path:path.join(cwd,'create-gamepad.png')});
    await create.getByRole('button',{name:'创建',exact:true}).click(); await expect(create).toBeHidden();
    const current = () => win.evaluate(async () => { const cfg=await window.api.config.get(); return cfg.workspaces.find(w=>w.id===cfg.activeWorkspaceId)!; });
    expect((await current()).avatar).toBe('builtin-workspace:gamepad');
    expect((await current()).avatarAccent).toMatch(/^#[0-9a-f]{6}$/i);
    const activeFace = () => win.locator('.agent-ws-stack:not(.agent-ws-stack-ghost) .agent-ws-stack-item.is-active .agent-float-avatar');
    await expect(activeFace().locator('img')).toHaveAttribute('src',/gamepad-[\w-]+\.webp$/);
    await activeFace().click({button:'right'});
    await win.locator('#ctx-item-workspace-edit').click();
    const edit = win.getByRole('dialog',{name:'编辑工作区'});
    const workspaceId = (await current()).id;
    const preparation = 'echo workspace-settings-regression';
    await test.step('编辑隔离准备命令并核对旧合入入口已移除', async () => {
      await edit.getByRole('button', { name: '更多设置' }).click();
      await expect(edit.getByRole('checkbox', { name: '自动合入' })).toHaveCount(0);
      await expect(edit.getByRole('list', { name: '最近合入记录' })).toHaveCount(0);
      expect(await win.evaluate(() => ({
        read: 'getAutoMerge' in window.api.workspaces,
        write: 'setAutoMerge' in window.api.workspaces
      }))).toEqual({ read: false, write: false });
      await edit.getByRole('button', { name: '隔离准备命令', exact: true }).click();
      await edit.getByRole('button', { name: '为 工作区 添加命令', exact: true }).click();
      await edit.getByRole('textbox', { name: '工作区：命令 1' }).fill(preparation);
      await edit.getByRole('button', { name: '保存准备命令', exact: true }).click();
      await expect(edit.getByText('准备命令已保存，创建隔离任务时执行。')).toBeVisible();
      expect((await win.evaluate(id => window.api.workspaces.getWorktreePreparation(id), workspaceId)).commands)
        .toEqual([preparation]);
      await edit.getByRole('button', { name: '更多设置' }).click();
    });
    await edit.getByRole('button',{name:'更换头像'}).click();
    await expect(edit.getByRole('option',{name:'通用游戏',exact:true})).toHaveAttribute('aria-selected','true');
    await edit.getByRole('option',{name:'新闻',exact:true}).click();
    await edit.getByRole('button',{name:'保存',exact:true}).click(); await expect(edit).toBeHidden();
    expect((await current()).avatar).toBe('builtin-workspace:news');
    await expect(activeFace().locator('img')).toHaveAttribute('src',/news-[\w-]+\.webp$/);
    await test.step('从旧版头像恢复并保存内置符号', async () => {
      const section = await openAvatarSettings(win);
      const symbols = section.getByRole('listbox', { name: '内置符号' });
      await expect(symbols.getByRole('option')).toHaveCount(24);
      await expect(symbols.getByRole('option', { name: '星探（探索者）' })).toHaveAttribute('aria-selected', 'true');
      await expect(section.locator('.create-ws-avatar-preview img')).toHaveAttribute('src', /scout-[\w-]+\.webp$/);
      await expect(section.getByPlaceholder('自定义 emoji')).toHaveCount(0);
      await expect(section.getByRole('button', { name: '用 emoji' })).toHaveCount(0);
      await symbols.getByRole('option', { name: '像素（设计师）' }).click();
      await expect.poll(() => win.evaluate(async () => (await window.api.config.get()).userAvatar))
        .toEqual({ ...expectedAvatar, value: 'pixel' });
      await symbols.getByRole('option', { name: '信使（协调员）' }).click();
      await expect.poll(() => win.evaluate(async () => (await window.api.config.get()).userAvatar)).toEqual(expectedAvatar);
    });
    await win.evaluate(() => { void window.api.app.quit(); }).catch(()=>{}); await app.close();
    app = await launch(); win=await app.firstWindow(); await win.locator('.app-shell').waitFor({timeout:60_000});
    expect((await win.evaluate(id => window.api.workspaces.getWorktreePreparation(id), workspaceId)).commands)
      .toEqual([preparation]);
    await expect(activeFace().locator('img')).toHaveAttribute('src',/news-[\w-]+\.webp$/);
    await activeFace().click({button:'right'});
    await win.locator('#ctx-item-workspace-edit').click();
    const restored = win.getByRole('dialog',{name:'编辑工作区'});
    await restored.getByRole('button',{name:'更换头像'}).click();
    await expect(restored.getByRole('option',{name:'新闻',exact:true})).toHaveAttribute('aria-selected','true');
    await restored.screenshot({path:path.join(cwd,'restarted-edit-news.png')});
    await restored.getByRole('button',{name:'关闭',exact:true}).click();
    await win.getByRole('button',{name:'全局看板',exact:true}).click();
    await expect(win.locator('.board-sched-card')).toHaveCount(0);
    const cfg=await win.evaluate(()=>window.api.config.get());
    expect(cfg.workspaces.find(w=>w.id==='legacy')?.avatar).toBe('😺');
    const disk=JSON.parse(fs.readFileSync(path.join(userData,'config.json'),'utf8'));
    expect(disk.workspaces.find((w:{name:string})=>w.name==='Workspace icon test').avatar).toBe('builtin-workspace:news');
    expect(disk.userAvatar).toEqual(expectedAvatar);
    expect(fs.existsSync(path.join(userData, 'avatars/user.png'))).toBe(false);
    await test.step('重启后仍选中已保存的符号并显示打包图片', async () => {
      const section = await openAvatarSettings(win);
      const symbols = section.getByRole('listbox', { name: '内置符号' });
      await expect(symbols.getByRole('option')).toHaveCount(24);
      await expect(symbols.getByRole('option', { name: '信使（协调员）' })).toHaveAttribute('aria-selected', 'true');
      const image = section.locator('.create-ws-avatar-preview img');
      await expect(image).toHaveAttribute('src', /courier-[\w-]+\.webp$/);
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(256);
      await expect(section.locator('.user-avatar-name-input')).toHaveValue(expectedAvatar.displayName);
    });
  } finally { await app.close().catch(()=>{}); }
});
