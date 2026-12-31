/** Each feature should be discoverable by task and by filename. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const docs = path.resolve(import.meta.dirname, '../docs');
const index = fs.readFileSync(path.join(docs, 'README.md'), 'utf8');
const features = fs.readdirSync(path.join(docs, 'features'), { withFileTypes: true })
  .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
  .map(entry => `features/${entry.name}`).sort();

function localLinks(markdown) {
  return [...markdown.matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)]
    .map(match => match[1].replace(/^\.\//, ''))
    .filter(link => !/^(?:[a-z]+:|\/\/)/i.test(link));
}

for (const heading of ['能力地图', '功能实现说明']) {
  const section = index.split(/^## /m).find(block => block.startsWith(heading));
  assert.ok(section, `docs/README.md 缺少「${heading}」`);
  const registered = localLinks(section).filter(link => link.startsWith('features/'));
  assert.deepEqual(registered.sort(), features, `「${heading}」应为每篇功能文档登记一次`);
}

const targets = localLinks(index);
const missing = targets.filter(link => !fs.existsSync(path.resolve(docs, link)));
assert.deepEqual(missing, [], 'docs/README.md 存在失效的本地链接');
console.log(`docs-feature-index: ${features.length} features in both sections, ${targets.length} local links checked`);
