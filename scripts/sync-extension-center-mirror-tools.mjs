// 索引仓使用自包含脚本，不依赖私有主仓或尚未公开的提交。
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { 'index-root': { type: 'string' }, check: { type: 'boolean' } } });
if (!values['index-root']) throw new Error('Provide --index-root pointing to the muster-extension-index checkout');
const root = fileURLToPath(new URL('..', import.meta.url));
const indexRoot = path.resolve(values['index-root']);
for (const name of ['build-extension-center-mirror.mjs', 'verify-extension-center-mirror.mjs']) {
  const source = await fs.readFile(path.join(root, 'scripts', name));
  const destination = path.join(indexRoot, 'scripts', name);
  if (values.check) {
    if (!source.equals(await fs.readFile(destination))) throw new Error(`Mirror tool drift: ${name}`);
  } else {
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, source);
  }
}
console.log(values.check ? 'Mirror tools match the host source.' : 'Mirror tools copied; review and commit both repositories.');
