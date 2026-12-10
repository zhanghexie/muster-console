/** Read failures preserve the retained legacy profile and panel-store data. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-write-failure-'));
const compile = createSharedCompiler(root, tmp);
const userProfileMod = await import(pathToFileURL(compile('main/memory/userProfile.ts')).href);
const panelStoreMod = await import(pathToFileURL(compile('main/memory/panelStore.ts')).href);
const { setUserProfileFilePath } = userProfileMod;
const { memorySaveEntry, memoryForget, memoryRestore } = panelStoreMod;
let counter = 0;
function freshWs(tag) {
  const ws = path.join(tmp, `${tag}-${++counter}`);
  fs.mkdirSync(ws, { recursive: true });
  return ws;
}

function withReadFailure(fileAbs, code, fn) {
  const orig = fs.readFileSync;
  let armed = true;
  fs.readFileSync = function injected(p, ...args) {
    if (armed && String(p) === fileAbs) {
      armed = false;
      const e = new Error(`injected ${code} for test`);
      e.code = code;
      throw e;
    }
    return orig.call(this, p, ...args);
  };
  const restore = () => {
    fs.readFileSync = orig;
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      return out.finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

try {
  // A5. appendProfileDirective（memory.remember 画像路由）：读失败→read_failed，旧画像不动
  const ws6 = freshWs('m3-profile-append');
  setUserProfileFilePath(ws6);
  fs.mkdirSync(path.join(ws6, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(ws6, 'memory', 'USER.md'), '<!-- observed: 2026-01-01 | status: active -->\nAlways 先给结论。\n');
  const r6 = withReadFailure(path.join(ws6, 'memory', 'USER.md'), 'EIO', () =>
    userProfileMod.appendProfileDirective('Never 铺垫。')
  );
  assert.equal(r6.ok, false);
  assert.equal(r6.code, 'read_failed');
  assert.ok(fs.readFileSync(path.join(ws6, 'memory', 'USER.md'), 'utf8').includes('先给结论'), '画像未被清空重写');
  // ENOENT 首建正常
  const ws6b = freshWs('m3-profile-append-create');
  setUserProfileFilePath(ws6b);
  const r6b = userProfileMod.appendProfileDirective('Always 简洁回复。');
  assert.ok(r6b.ok, `画像首建应成功：${r6b.ok ? '' : r6b.message}`);
  assert.ok(fs.readFileSync(path.join(ws6b, 'memory', 'USER.md'), 'utf8').includes('简洁回复'));

  // A6. 面板写路径（saveEntry/forget/restore）：读失败抛错、正文与回收站不动
  const ws7 = freshWs('m3-panel');
  const t7 = path.join(ws7, 'docs', 'memory', 'MEMORY.md');
  fs.mkdirSync(path.dirname(t7), { recursive: true });
  fs.writeFileSync(t7, '<!-- 2026-01-01 10:00:00 [s1] -->\n#lesson PANEL_KEEP 条目。\n');
  const before7 = fs.readFileSync(t7);
  const hash7 = panelStoreMod.memoryGet(ws7).hash;
  const entryId7 = panelStoreMod.memoryGet(ws7).entries[0].id;
  let saveErr = null;
  try {
    withReadFailure(t7, 'EIO', () => memorySaveEntry(ws7, hash7, { tags: [], links: [], text: '面板新条目' }));
  } catch (e) {
    saveErr = e;
  }
  assert.ok(saveErr, 'saveEntry 读失败应抛错');
  assert.match(String(saveErr.message), /EIO|中止写入/);
  let forgetErr = null;
  try {
    withReadFailure(t7, 'EIO', () => memoryForget(ws7, hash7, entryId7));
  } catch (e) {
    forgetErr = e;
  }
  assert.ok(forgetErr, 'forget 读失败应抛错');
  assert.match(String(forgetErr.message), /EIO|中止写入/);
  assert.ok(fs.readFileSync(t7).equals(before7), '面板正文字节不变');
  // 真实 forget 造回收站记录，再在 restore 读失败时验证：正文不动、备份不丢
  const forgot = memoryForget(ws7, hash7, entryId7);
  assert.equal(forgot.stale, false);
  const recoveryId = forgot.recoveryId;
  const hashAfterForget = panelStoreMod.memoryGet(ws7).hash;
  let restoreErr = null;
  try {
    withReadFailure(t7, 'EIO', () => memoryRestore(ws7, hashAfterForget, recoveryId));
  } catch (e) {
    restoreErr = e;
  }
  assert.ok(restoreErr, 'restore 读失败应抛错');
  assert.match(String(restoreErr.message), /EIO|中止写入/);
  assert.equal(fs.readFileSync(t7, 'utf8'), '', 'restore 失败不写正文（forget 后的空文件保持）');
  assert.ok(
    fs.existsSync(path.join(ws7, 'docs', 'memory', 'recovery', `${recoveryId}.json`)),
    '恢复备份未被消费（失败不丢数据）'
  );
  // 读恢复后重试 restore 成功（故障是瞬时的）
  const restored = memoryRestore(ws7, hashAfterForget, recoveryId);
  assert.equal(restored.stale, false, '读恢复后 restore 正常');
  // ENOENT 首建：无文件时 saveEntry 仍可创建
  const ws7b = freshWs('m3-panel-create');
  const r7b = memorySaveEntry(ws7b, '', { tags: [], links: [], text: '首条面板条目' });
  assert.equal(r7b.stale, false, `无文件首建不 stale：${JSON.stringify(r7b).slice(0, 120)}`);
  assert.ok(fs.readFileSync(path.join(ws7b, 'docs', 'memory', 'MEMORY.md'), 'utf8').includes('首条面板条目'));


} finally {
  setUserProfileFilePath(null);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('memory-approval-recovery: retained write failure guards passed');
