// Each group runs in a new Electron process. The frame and still lists are the
// only files promoted out of its private scratch directory. Names omit locale.
export const groups = {
  board: {
    steps: ['tour-board', 'handoff'],
    takes: ['parallel', 'stage', 'boardmove', 'handoff'],
    stills: ['parallel', 'stage', 'board', 'arranged', 'canvas', 'transferred'],
  },
  dispatch: {
    steps: ['intro', 'checklist', 'close'],
    takes: ['switch', 'delegate', 'harness', 'manual', 'todo'],
    stills: ['workers', 'harness', 'manual'],
  },
  tools: {
    steps: ['intro', 'checklist', 'close', 'extras', 'terminal', 'scan', 'git'],
    takes: ['daily', 'animation', 'cube', 'media', 'terminal', 'virtual'],
    stills: ['daily', 'animation', 'cube', 'media', 'terminal'],
  },
  ride: {
    steps: ['ride'],
    takes: ['split9', 'mail9', 'ride'],
    stills: ['letters', 'stars', 'tasks'],
  },
  cli: {
    steps: ['cli9'],
    takes: ['composer9'],
    stills: ['cli9'],
    needs: 'stars',
  },
  workflow: {
    steps: ['flow10'],
    takes: ['flowtypes', 'flowrun'],
    stills: ['graph', 'config', 'sequential', 'flowrun'],
  },
  expert: {
    steps: ['expert11'],
    takes: ['friends'],
    stills: ['expert'],
  },
  recall: {
    steps: ['share9'],
    takes: ['remember', 'lookup'],
    stills: ['remember', 'lookup'],
  },
  memory: {
    steps: ['memory'],
    takes: ['memory'],
    stills: ['recall'],
  },
  details: {
    steps: ['report', 'filter', 'notes'],
    takes: ['report', 'diagram', 'bookmark', 'reminder', 'queue'],
    stills: ['details'],
  },
  interactive: {
    steps: ['viz9'],
    takes: ['interactive'],
    stills: ['interactive'],
  },
  web: {
    steps: ['home11', 'keys11', 'verify11'],
    takes: ['browser', 'agent-browser'],
    stills: ['browser-home', 'agent-browser'],
  },
};
export const languages = ['zh', 'en'];
export const mobile = ['mobile-recent', 'mobile-board', 'mobile-answer'];
