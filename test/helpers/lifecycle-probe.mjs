/**
 * 生成「复用 gui-host-lifecycle 前置夹具」的临时 probe。
 *
 * 多个专项用例（turn-changes-host-resilience、gui-desktop-retry-stop…）只借用
 * gui-host-lifecycle.mjs 的转译器/electron stub/makeHost/makeFakeDriver 前置段，
 * 再拼上自己的断言体，写到 `.tmp/<name>/…` 里执行。生成物已不在 test/ 下，前置段
 * 里两类相对定位会失效，必须在生成时重写：
 *   1) `const root = …'..');` 会按生成目录解析，钉回真实仓库根；
 *   2) `./helpers/*` 相对导入会去 `.tmp/<name>/helpers/*` 找文件 → ERR_MODULE_NOT_FOUND，
 *      改写为真实 helpers 目录的绝对 file URL。
 * 第 2 步按目录整体改写（不逐个 helper 包名替换）：fixture 侧新增 helper 依赖时，
 * 各生成器不必跟着改，也不会再出现「只复刻了一个 import」的半吊子状态。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const FIXTURE = path.join('test', 'gui-host-lifecycle.mjs');
const BOUNDARY = 'const tests = [';
const ROOT_DECLARATION = "const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');";
const HELPER_IMPORT = /(from\s+')(\.\/helpers\/[^']+)(')/g;

/** gui-host-lifecycle 的前置夹具源码（root 已钉到 root，helper 导入已绝对化）。 */
export function lifecyclePrelude(root) {
  const fixturePath = path.join(root, FIXTURE);
  const source = fs.readFileSync(fixturePath, 'utf8');
  const split = source.indexOf(BOUNDARY);
  assert.ok(split > 0, `gui-host-lifecycle fixture boundary changed (${BOUNDARY}); recheck lifecycle-probe`);
  const prelude = source.slice(0, split);
  assert.ok(prelude.includes(ROOT_DECLARATION), 'gui-host-lifecycle fixture root declaration changed; recheck lifecycle-probe');
  const fixtureDir = path.dirname(fixturePath);
  const rewritten = prelude
    .replace(ROOT_DECLARATION, `const root = ${JSON.stringify(root)};`)
    .replace(HELPER_IMPORT, (match, head, specifier, tail) => {
      const target = path.resolve(fixtureDir, specifier);
      assert.ok(fs.existsSync(target), `gui-host-lifecycle helper import is stale: ${specifier}`);
      return `${head}${pathToFileURL(target).href}${tail}`;
    });
  // 静态 `from './helpers/…'` 已全部改写；若 fixture 换成 import('./helpers/…') 之类的新形态，
  // 这里直接失败，避免生成物带着失效相对路径跑到运行期才报 ERR_MODULE_NOT_FOUND。
  assert.ok(!/['"]\.\/helpers\//.test(rewritten), 'gui-host-lifecycle has a non-`from` relative helper import; extend lifecycle-probe');
  return rewritten;
}
