await typeTerm(
  "check_sets() { clear; printf '\\033[36mAFTERGLOW    /    Schedule checks\\033[0m\\n\\n'; node --test tests/schedule.test.mjs; printf '\\n  Source    src/schedule.mjs:7\\n  Preview   " +
    url +
    "/\\n\\n'; }"
);
await sleep(300);
await typeTerm('check_sets');
await sleep(1100);
await lift();
await rest(450);
await native('terminal');
await record(
  'terminal',
  async () => {
    await sleep(540);
    await touch('.terminal-scan-button', 1090);
    await touch('.term-scan-hit.is-loc', 480);
    await touch('[class*=scan] button.ui-btn', 410);
    await rest(1250);
  },
  4800
);
await see('path');
await probe('.git-repo-tree-leaf,.right-tab,.right-icon[title*=资源],.side-tools-panel', 8);
