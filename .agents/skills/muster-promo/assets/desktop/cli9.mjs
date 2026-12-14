await startSet();
await select(0);
fs.writeFileSync(path.join(project, '.demo-attach'), lang);
const id = await page.evaluate(
  async ([workspaceId, cwd, name]) => {
    const s = await window.api.sessions.create({
      workspaceId,
      cwd,
      rootId: 'app',
      name,
      runtime: 'claude-code',
      force: true,
    });
    await window.api.sessions.select(s.id);
    return s.id;
  },
  [workspaceId, project, t('演出表验收', 'Schedule review')]
);
await rest(1800);
await s();
await lift();
const bytes = fs.readFileSync(path.join(studio, lang + '-stars.png')).toString('base64');
await record(
  'composer9',
  async () => {
    await touch('.cli-composer-toggle', 450);
    const box = page.locator('.composer-editable:visible').last();
    await box.focus();
    const text = t(
      '核对演出表中的重叠提示。\n保留两颗星，标出重叠的分钟数。',
      'Check the overlap warning in the schedule.\nKeep both stars and show the overlap in minutes.'
    );
    await box.evaluate((el, text) => {
      const d = new DataTransfer();
      d.setData('text/plain', text);
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    }, text);
    assert.ok((await box.innerText()).includes(text.split('\n')[0]));
    await rest(630);
    await box.evaluate((el, b) => {
      const d = new DataTransfer();
      d.items.add(
        new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], 'Afterglow.png', { type: 'image/png' })
      );
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
    }, bytes);
    const open = page.locator('.agent-composer-image-open:visible').last();
    await open.waitFor({ timeout: 2100 });
    await rest(840);
    await touch(open, 720);
    await rest(410);
    await press('Escape', 580);
    await box.focus();
    await press('Enter', 1170);
    await rest(470);
    assert.equal(await open.isVisible(), false);
  },
  6650
);
await native('cli9');
