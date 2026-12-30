/**
 * 调度事件泵流式 token 合批与反压止血回归：
 * 1. leading-edge 首包立即送达（零首字延迟），窗口内高频连续 token 合并成单次 IPC 并保持 eventSeq 严格连续；
 * 2. agent:done / agent:message / 切换 messageId 或 partIndex 前强制同步排空待发 token，绝不乱序；
 * 3. 主窗口 unresponsive（critical 压力）期间首包也进入缓发合批，恢复 normal 后立刻排空。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSharedCompiler } from './helpers/shared-compile.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-eventbus-bp-'));
try {
  const compile = createSharedCompiler(process.cwd(), tmp);
  const { emit, flushPendingTokens } = await import(pathToFileURL(compile('main/agent/orchestrator/eventBus.ts')).href);
  const { setRendererUnresponsive, resetBackpressureForTest } = await import(
    pathToFileURL(compile('main/stability/backpressure.ts')).href
  );

  const makeHost = () => {
    const sent = [];
    const host = {
      eventListeners: new Set(),
      buckets: new Map(),
      ctx: {
        getWindow: () => ({
          webContents: {
            send: (channel, payload) => sent.push({ channel, payload })
          }
        })
      }
    };
    return { host, sent };
  };

  // 1. leading + trailing 合批 & 非 token 事件前同步冲刷保序
  {
    resetBackpressureForTest();
    const { host, sent } = makeHost();
    emit(host, 'agent:token', { workspaceId: 'ws-1', messageId: 'm1', partIndex: 0, token: 'A' });
    emit(host, 'agent:token', { workspaceId: 'ws-1', messageId: 'm1', partIndex: 0, token: 'B' });
    emit(host, 'agent:token', { workspaceId: 'ws-1', messageId: 'm1', partIndex: 0, token: 'C' });
    // 首包直发，后续 B+C 合并待发
    assert.equal(sent.length, 1);
    assert.equal(sent[0].payload.token, 'A');
    assert.equal(sent[0].payload.eventSeq, 1);

    // agent:done 抵达时必须先同步冲刷 BC（eventSeq=2），再发 done（eventSeq=3）
    emit(host, 'agent:done', { workspaceId: 'ws-1', message: { id: 'm1', role: 'assistant', content: 'ABC', createdAt: 1 } });
    assert.equal(sent.length, 3);
    assert.equal(sent[1].channel, 'agent:token');
    assert.equal(sent[1].payload.token, 'BC');
    assert.equal(sent[1].payload.eventSeq, 2);
    assert.equal(sent[2].channel, 'agent:done');
    assert.equal(sent[2].payload.eventSeq, 3);
  }

  // 2. 切换 partIndex / messageId 同步冲刷旧缓冲
  {
    resetBackpressureForTest();
    const { host, sent } = makeHost();
    emit(host, 'agent:token', { workspaceId: 'ws-2', messageId: 'm1', partIndex: 0, token: '1' });
    emit(host, 'agent:token', { workspaceId: 'ws-2', messageId: 'm1', partIndex: 0, token: '2' });
    emit(host, 'agent:token', { workspaceId: 'ws-2', messageId: 'm1', partIndex: 1, token: 'X' });
    flushPendingTokens(host, 'ws-2');
    assert.deepEqual(
      sent.map(item => [item.payload.partIndex, item.payload.token, item.payload.eventSeq]),
      [
        [0, '1', 1],
        [0, '2', 2],
        [1, 'X', 3]
      ]
    );
  }

  // 3. critical 反压（主窗口 unresponsive）持续期间真正暂停所有 token 推送（超过 200ms 仍为 0），恢复后立即排空
  {
    resetBackpressureForTest();
    const { host, sent } = makeHost();
    setRendererUnresponsive(true);
    emit(host, 'agent:token', { workspaceId: 'ws-3', messageId: 'm1', partIndex: 0, token: 'H' });
    emit(host, 'agent:token', { workspaceId: 'ws-3', messageId: 'm1', partIndex: 0, token: 'i' });
    assert.equal(sent.length, 0, 'critical 反压期间应暂缓高频 token IPC');

    // 持续保持 critical 超过 200ms：绝不得定时漏发
    await new Promise(r => setTimeout(r, 200));
    assert.equal(sent.length, 0, 'critical 持续期间不得继续发射 token');

    setRendererUnresponsive(false);
    assert.equal(sent.length, 1, '压力恢复 normal 应立即合并排空');
    assert.equal(sent[0].payload.token, 'Hi');
    assert.equal(sent[0].payload.eventSeq, 1);
  }

  // 4. critical 期间超大缓冲溢出时，内存封顶并在恢复后走历史快照追平
  {
    resetBackpressureForTest();
    const { host, sent } = makeHost();
    host.buckets.set('ws-4', {
      display: [{ id: 'm-big', role: 'assistant', content: 'BIG_FINAL', createdAt: 1 }],
      busy: true
    });
    setRendererUnresponsive(true);
    emit(host, 'agent:token', { workspaceId: 'ws-4', messageId: 'm-big', partIndex: 0, token: 'x'.repeat(200 * 1024) });
    emit(host, 'agent:token', { workspaceId: 'ws-4', messageId: 'm-big', partIndex: 0, token: 'y'.repeat(200 * 1024) });
    assert.equal(sent.length, 0);

    setRendererUnresponsive(false);
    assert.equal(sent.length, 1, 'overflow 恢复后应发一次历史快照追平');
    assert.equal(sent[0].channel, 'agent:history');
    assert.equal(sent[0].payload.eventSeq, 1);
  }

  // 5. 正常流式 pending 期间调用 flushPendingTokens 对齐快照 eventSeq，之后不重复发射
  {
    resetBackpressureForTest();
    const { host, sent } = makeHost();
    emit(host, 'agent:token', { workspaceId: 'ws-5', messageId: 'm1', partIndex: 0, token: 'A' });
    emit(host, 'agent:token', { workspaceId: 'ws-5', messageId: 'm1', partIndex: 0, token: 'B' });
    assert.equal(sent.length, 1);
    flushPendingTokens(host, 'ws-5', true);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].payload.token, 'B');
    assert.equal(sent[1].payload.eventSeq, 2);
    await new Promise(r => setTimeout(r, 40));
    assert.equal(sent.length, 2, 'flush 后冷却窗结束不得再发重复 token');
  }

  resetBackpressureForTest();
  console.log('orchestrator-eventbus-backpressure: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
