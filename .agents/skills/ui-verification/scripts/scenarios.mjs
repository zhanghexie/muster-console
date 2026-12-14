// Reuse production component fixtures and their existing assertions. Never run a broad suite from a hint.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, skill } from './paths.mjs';

const entry = (name, target, widths = [780, 390]) => ({
  fixture: path.join(root, 'test/fixtures', name + '.tsx'),
  scenario: path.join(root, 'test/fixtures', name + '-scenario.mjs'),
  target,
  widths
});
const composer = {
  fixture: path.join(skill, 'assets/composer-fixture.tsx'),
  scenario: path.join(skill, 'assets/composer-scenario.mjs'),
  target: '.chat-input-shell'
};
export const presets = {
  composer,
  editor: { ...composer, scenario: path.join(skill, 'assets/editor-scenario.mjs') },
  picker: entry('custom-select-native', 'main'),
  overlay: entry('overlay-keyboard', 'main'),
  focus: entry('keyboard-focus-visual', '.ext-nav-tree'),
  motion: entry('interaction-motion', '.interaction-motion-fixture', [980]),
  activity: entry('activity-indicators', 'main'),
  markdown: entry('markdown-code-block', '.chat-msg.is-scheduler-reply .md-body.chat-text'),
  tasks: entry('background-tasks-panel', '.chat-input-shell')
};

const rules = [
  [
    /composer|chatinput|chat-input|markdowneditor/i,
    ['composer', 'editor'],
    ['composer-live-markdown', 'composer-keyboard-send'],
    [],
    ['composer-send-actions']
  ],
  [
    /customselect|custom-select|native-select|picker/i,
    ['picker'],
    ['custom-select', 'custom-select-native'],
    ['select-badge-visual']
  ],
  [
    /tooltip|contextmenu|overlay|float\.css/i,
    ['overlay'],
    ['overlay-presence-escape', 'context-menu-flyout', 'tooltip-placement']
  ],
  [
    /keyboard-focus|extensionnavigation|extension-navigation|keybinding/i,
    ['focus'],
    ['extension-navigation'],
    ['keyboard-focus-visual']
  ],
  [/motion|interactionpreferences|segmented/i, ['motion'], ['motion-presence', 'settings-segmented-motion']],
  [
    /thinking|compactdivider|activity-indicator/i,
    ['activity'],
    ['thinking-indicator'],
    ['activity-indicators-visual']
  ],
  [
    /markdown|chatmessageview|codeblock/i,
    ['markdown'],
    ['chat-markdown-render-boundary'],
    ['markdown-code-block-visual']
  ],
  [/bgtask|backgroundtask/i, ['tasks'], ['bg-tasks-panel'], ['background-tasks-panel-visual']],
  [/leftpanel|resize|selection\.css|splitpane/i, [], [], ['left-selection-resize-visual']],
  [/^base\.css$|^theme\.ts$|^styles\.css$/i, ['focus', 'picker', 'composer'], [], ['select-badge-visual']],
  [/terminalview|terminal\.css/i, [], ['terminal-escape'], ['terminal-escape-visual']]
];
export function suggest(files) {
  const plan = { presets: [], unit: [], visual: [], e2e: [], unmatched: [] };
  for (const file of files) {
    const name = path.posix.basename(file.replaceAll('\\', '/'));
    const matches = rules.filter(([regex]) => regex.test(name));
    if (!matches.length) plan.unmatched.push(file);
    for (const [, names, unit, visual = [], e2e = []] of matches) {
      plan.presets.push(...names);
      plan.unit.push(...unit.map((n) => 'test/unit/' + n + '.spec.tsx'));
      plan.visual.push(...visual.map((n) => 'test/' + n + '.mjs'));
      plan.e2e.push(...e2e.map((n) => 'test/e2e/' + n + '.spec.ts'));
    }
  }
  return Object.fromEntries(Object.entries(plan).map(([key, items]) => [key, [...new Set(items)]]));
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const files = process.argv.slice(2);
  console.log(JSON.stringify(files.length ? suggest(files) : Object.keys(presets), null, 2));
}
