import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Branch navigation keeps every entry. Safety needs to discard a settled
// evidence branch while keeping the same in-memory session and its chat history.
const core = path.join(path.dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))), 'core');
const method = `    restoreInMemoryCheckpoint(leafId) {
        if (this.persist)
            throw new Error("Cannot discard persisted session history");
        if (leafId !== null && !this.byId.has(leafId))
            throw new Error("Session checkpoint does not exist");
        const header = this.getHeader();
        const branch = leafId === null ? [] : this.getBranch(leafId);
        this.fileEntries = header ? [header, ...branch] : branch;
        this._buildIndex();
    }
`;
const declaration = '    /** Keep only the checkpoint branch of an in-memory session, preserving its ID. */\n'
  + '    restoreInMemoryCheckpoint(leafId: string | null): void;\n';

for (const [suffix, anchor, addition] of [
  ['js', '    resetLeaf() {\n        this.leafId = null;\n    }\n', method],
  ['d.ts', '    resetLeaf(): void;\n', declaration],
]) {
  const file = path.join(core, `session-manager.${suffix}`);
  const source = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const original = source.replace(addition, '');
  if (original.split(anchor).length !== 2 || original.includes('restoreInMemoryCheckpoint'))
    throw new Error('Pi SessionManager changed. Review the safety transcript patch.');
  const patched = original.replace(anchor, anchor + addition);
  if (patched !== source) fs.writeFileSync(file, patched);
}
