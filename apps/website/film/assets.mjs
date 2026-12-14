// Shared by the film, README/website exporters and the project production skill.
// Clip segments are [source take, milliseconds]. The film uses its shot ID unless remapped.
export const takeNames = {
  board: 'boardmove',
  canvas: 'handoff',
  flow: 'flowtypes',
  split: 'split9',
  mail: 'mail9',
  composer: 'composer9',
  result: 'agent-browser',
};
export const stills = {
  workspaces: 'parallel',
  stage: 'stage',
  expert: 'expert',
  workflow: 'graph',
  'workflow-settings': 'config',
  'browser-home': 'browser-home',
  'agent-browser': 'agent-browser',
  board: 'board',
  'festival-mail': 'letters',
  'festival-memory': 'recall',
  preview: 'stars',
  delegate: 'workers',
};
export const photos = ['harness', 'terminal', 'details'];
export const clips = {
  'switch-project': [
    ['switch', 5650],
    ['delegate', 5900],
    ['workers', 1300],
  ],
  workspaces: [
    ['parallel', 5750],
    ['stage', 4850],
  ],
  board: [['boardmove', 3850]],
  workflow: [
    ['flowtypes', 5850],
    ['flowrun', 5150],
  ],
  'festival-mail': [['mail9', 8820]],
  'festival-screen': [['ride', 5950]],
  expert: [['friends', 12500]],
  'browser-home': [['browser', 6500]],
  'agent-browser': [['agent-browser', 7500]],
  'canvas-handoff': [['handoff', 4810]],
  'shared-todo': [['todo', 5280]],
  'little-things': [
    ['report', 3140],
    ['interactive', 3200],
    ['reminder', 2150],
    ['queue', 3180],
    ['diagram', 2240],
    ['bookmark', 3020],
  ],
  terminal: [
    ['terminal', 4280],
    ['composer9', 6250],
  ],
};
