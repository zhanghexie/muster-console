global.demoReply = () => undefined;
global.sh = await page.evaluate(
  async ([workspaceId, cwd]) => {
    const s = await window.api.sessions.create({
      workspaceId,
      cwd,
      rootId: 'app',
      shellProfileId: 'bash',
      name: 'Afterglow · QA',
    });
    await window.api.sessions.select(s.id);
    return s.id;
  },
  [workspaceId, project]
);
await sleep(1160);
global.typeTerm = async (line) => page.evaluate(([id, s]) => window.api.pty.input(id, s + '\r'), [sh, line]);
await typeTerm('export PS1="afterglow  ›  "; unset PROMPT_COMMAND; clear');
await sleep(350);
await typeTerm(
  "printf '\\033[36mAfterglow   /   Schedule checks\\033[0m\\n\\n'; node --test tests/schedule.test.mjs"
);
await sleep(950);
await typeTerm("printf '  src/schedule.mjs:7\\n  " + url + "/\\n'");
await rest(410);
await s();
await probe(
  '.terminal-view button,.cli-session-view button,button[aria-label*=屏],.composer-editable:visible',
  14
);
