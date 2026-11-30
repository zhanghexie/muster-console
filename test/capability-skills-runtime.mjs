/** Runtime bridge keeps host built-ins explicit while user skills use two universal roots. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'universal-skill-runtime-'));
const require = createRequire(import.meta.url);
const yamlDirectory = path.dirname(require.resolve('yaml/package.json'));
const yamlShim = path.join(temporary, 'node_modules', 'yaml');
fs.mkdirSync(yamlShim, { recursive: true });
fs.writeFileSync(path.join(yamlShim, 'package.json'), JSON.stringify({ name: 'yaml', main: 'index.cjs' }));
fs.writeFileSync(path.join(yamlShim, 'index.cjs'), `module.exports = require(${JSON.stringify(yamlDirectory)});\n`);
const compile = createSharedCompiler(root, temporary);
const { SkillsManagementService } = await import(pathToFileURL(compile('main/capabilityManagement/skills.ts')).href);
const { resolveHostSkillRootDir } = await import(pathToFileURL(compile('main/metaAgent/hostDomainSkills.ts')).href);
const home = path.join(temporary, 'home');
const project = path.join(temporary, 'project');
fs.mkdirSync(home, { recursive: true }); fs.mkdirSync(project, { recursive: true });
fs.mkdirSync(path.join(home, '.agents', 'skills'), { recursive: true });
fs.mkdirSync(path.join(project, '.agents', 'skills'), { recursive: true });
// The service resolves the host skill root from the process home, not from `homeDir`, so the
// fixture owns the home directory instead of depending on whether the runner has one.
const originalHomedir = os.homedir;
os.homedir = () => home; syncBuiltinESMExports();
const hostRoot = path.join(home, '.muster', 'skills');
fs.mkdirSync(path.join(hostRoot, 'memory'), { recursive: true });
fs.writeFileSync(path.join(hostRoot, 'memory', 'SKILL.md'), ['---', 'name: memory', 'description: Isolated host fixture', '---', 'Body', ''].join(String.fromCharCode(10)));
const service = new SkillsManagementService({ homeDir: home, userDataDir: path.join(temporary, 'data'), getProjectPaths: () => [project], watch: false });
try {
  const piPaths = service.additionalSkillPaths([project], 'pi-gui');
  assert.ok(piPaths.includes(path.join(home, '.agents', 'skills')));
  assert.ok(piPaths.includes(path.join(project, '.agents', 'skills')));
  assert.equal(resolveHostSkillRootDir(), hostRoot, 'the host root follows the fixture home');
  assert.ok(piPaths.includes(hostRoot), 'host Pi loading receives the private built-in root explicitly');
  const otherPaths = service.additionalSkillPaths([project], 'claude-cli');
  assert.ok(otherPaths.includes(path.join(home, '.agents', 'skills')));
  assert.ok(otherPaths.includes(path.join(project, '.agents', 'skills')));
  assert.ok(!otherPaths.includes(hostRoot), 'non-host targets do not receive host built-ins');
} finally {
  service.dispose();
}
// A home directory reached through an alias stays one directory: symlinks, junctions
// and macOS `/var` all make realpath() leave the configured root lexically. Host
// built-ins must survive that, otherwise every host-owned skill silently disappears.
const realHome = path.join(temporary, 'real-home'), aliasHome = path.join(temporary, 'alias-home');
os.homedir = originalHomedir; syncBuiltinESMExports();
const builtin = path.join(realHome, '.muster', 'skills', 'memory');
fs.mkdirSync(builtin, { recursive: true });
fs.writeFileSync(path.join(builtin, 'SKILL.md'), ['---', 'name: memory', 'description: Isolated alias fixture', '---', 'Body', ''].join('\n'));
fs.symlinkSync(realHome, aliasHome, process.platform === 'win32' ? 'junction' : 'dir');
os.homedir = () => aliasHome; syncBuiltinESMExports();
const aliasService = new SkillsManagementService({ homeDir: aliasHome, userDataDir: path.join(temporary, 'alias-data'), getProjectPaths: () => [project], watch: false });
try {
  const aliasRoot = path.join(aliasHome, '.muster', 'skills');
  assert.equal(resolveHostSkillRootDir(), aliasRoot, 'the host root follows the configured home alias');
  const filter = await aliasService.prepareRuntimeSkillFilter('pi-gui', [project]);
  const admitted = filter([{ filePath: path.join(aliasRoot, 'memory', 'SKILL.md'), name: 'memory' }]);
  assert.deepEqual(admitted.map(skill => skill.name), ['memory'], 'host built-ins stay admitted through an aliased home');
  console.log('capability-skills-runtime: ok');
} finally {
  aliasService.dispose();
  os.homedir = originalHomedir; syncBuiltinESMExports();
  fs.rmSync(temporary, { recursive: true, force: true });
}
