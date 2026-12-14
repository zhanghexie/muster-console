const fs = require('node:fs'),
  cp = require('node:child_process');
module.exports = (dir, zh) => {
  const git = (...args) =>
    cp.execFileSync(
      'git',
      [
        '-c',
        'user.name=Afterglow',
        '-c',
        'user.email=demo@example.com',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd: dir }
    );
  git('init', '--quiet', '-b', 'main');
  fs.mkdirSync(dir + '/src');
  fs.mkdirSync(dir + '/tests');
  const before = `export function overlapMinutes(first, second) {
  const start = Math.max(first.start, second.start)
  const end = Math.min(first.end, second.end)
  return end - start
}

export function hasConflict(first, second) {
  return overlapMinutes(first, second) >= 0
}
`;
  fs.writeFileSync(dir + '/src/schedule.mjs', before);
  fs.writeFileSync(
    dir + '/tests/schedule.test.mjs',
    `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hasConflict, overlapMinutes } from '../src/schedule.mjs'

const main   = { start: 900, end: 960 }
const forest = { start: 945, end: 990 }
const lake   = { start: 960, end: 1020 }

test('Main + Lake     /   Back-to-back sets', () => {
  assert.equal(hasConflict(main, lake), false)
})

test('Main + Forest   /   15 min overlap', () => {
  assert.equal(overlapMinutes(main, forest), 15)
})

test('Forest + Lake   /   30 min overlap', () => {
  assert.equal(overlapMinutes(forest, lake), 30)
})
`
  );
  git('add', 'src', 'tests', 'index.html');
  git('commit', '-qm', 'Schedule conflict checks');
  fs.writeFileSync(
    dir + '/src/schedule.mjs',
    before.replace('return end - start', 'return Math.max(0, end - start)').replace('>= 0', '> 0')
  );
};
