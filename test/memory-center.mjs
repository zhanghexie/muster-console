/** Current transcript indexing and MemoryService shutdown use isolated SQLite fixtures. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';
import { sqliteFts5Supported } from './helpers/sqlite-fts5.mjs';

if (!(await sqliteFts5Supported())) {
  console.log('skip: 当前 Node 的 node:sqlite 缺 fts5 扩展');
  process.exit(0);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-center-'));
const compile = createSharedCompiler(root, tmp);
const { MemoryService } = await import(pathToFileURL(compile('main/memory/service.ts')).href);
const { indexSchedulerTranscript } = await import(pathToFileURL(compile('main/memory/transcriptIndex.ts')).href);
const svc = new MemoryService();
try {
/* ---------------- 7b. 调度转录索引落 ingestedSessionId（A2-4-2）---------------- */
{
  // 独立工作区：只允许「跑一次 index」产生的 transcript chunk 在库，
  // 这样 transcriptSessions>=1 ⟺ insertChunk 带上了 ingestedSessionId（还原即红）
  const wsT = path.join(tmp, 'transcript');
  fs.mkdirSync(wsT);
  const dbT = svc.init(wsT);
  const r = indexSchedulerTranscript(dbT, {
    sessionKey: 'pi-sess-a242',
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: '调度转录索引回归第一段：足够长的正文用于越过最短字符门槛并完成一次真实落库。'
      },
      {
        id: 'm2',
        role: 'assistant',
        content: '调度转录索引回归第二段：同样越过门槛，验证多消息窗口逐块携带会话键。'
      }
    ],
    now: Date.now()
  });
  assert.equal(r.ok, true, '索引入口 ok');
  assert.ok(r.added >= 1, '索引至少落一块');
  const rows = dbT.handle.prepare("SELECT count(*) AS count FROM chunks WHERE source_type = ? AND ingested_session_id = ?").get('transcript', 'pi-sess-a242');
  assert.ok(Number(rows.count) >= 1, '转录块携带来源会话身份');
}

/* ---------------- 7c. 关库→rm 必须完成（A2-3-1 守卫）---------------- */
{
  // 复刻 sandbox:reset 的痛点：打开中的 sqlite 句柄在 Windows 上锁住库文件与
  // -wal/-shm，目录 rm 直接 EPERM。契约：closeAll() 释放句柄后目录必须可删
  // （还原即红：去掉 closeAll，rm 对着打开中的库文件抛 EPERM/EBUSY）。
  const wsRoot = path.join(tmp, 'memory-center-ws-rm');
  const wsSub = path.join(wsRoot, 'sub');
  fs.mkdirSync(wsSub, { recursive: true });
  svc.init(wsSub);
  await svc.closeAll();
  await assert.doesNotReject(() =>
    fs.promises.rm(wsRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  );
  // 修复历史遗留：此处原调用未定义的 ok() 助手（HEAD 上 7c 节即崩），改回与其他
  // 节一致的 console.log 进度行
  console.log('ok: 7c 关库→rm 必须完成：closeAll 释放句柄后目录可删（A2-3-1）');
}

} finally {
  svc.closeAll();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log('memory-center: transcript indexing and service shutdown passed');
