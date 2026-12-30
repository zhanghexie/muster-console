/**
 * Markdown 流式块级分片与本地路径链接同步快路径回归：
 * 1. splitStreamingMarkdownBlocks 仅在安全顶层空行处切分，不拆未闭合代码围栏、$$ 公式、列表、引用、HTML 块，
 *    遇到引用式链接定义时退回整段解析；
 * 2. 流式追加内容到尾块时，已完成前序块的 DOM 节点保持复用不重挂载；
 * 3. ChatMarkdownBody 在 existsCache 已预热时首帧同步输出 linkified 路径链接，不发多余 fs.exists IPC。
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MarkdownBody, splitStreamingMarkdownBlocks } from '../../src/renderer/src/components/MarkdownBody';
import { ChatMarkdownBody } from '../../src/renderer/src/chatSurface/ChatMarkdownBody';
import { currentApiMock } from './helpers/api-mock';

describe('splitStreamingMarkdownBlocks 与流式块级 memo', () => {
  it('按顶层安全边界切分段落、代码块与数学块，且不拆未闭合围栏或列表', () => {
    const pad = '这是一段足够长的已完成正文，确保超过 320 字符分片阈值以触发流式块级拆分。'.repeat(10);
    const md = [
      pad,
      '',
      '```ts',
      'const a = 1;',
      '',
      'const b = 2;',
      '```',
      '',
      '$$',
      'x = 1',
      '',
      'y = 2',
      '$$',
      '',
      '正在输入的尾段'
    ].join('\n');

    const blocks = splitStreamingMarkdownBlocks(md);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toBe(pad);
    expect(blocks[1]).toContain('const a = 1;\n\nconst b = 2;');
    expect(blocks[2]).toContain('x = 1\n\ny = 2');
    expect(blocks[3]).toBe('正在输入的尾段');
  });

  it('未闭合围栏、续接列表项与引用式链接定义不被错误切分', () => {
    const intro = '前置引言段落内容。'.repeat(40);
    const unclosedFence = `${intro}\n\n\`\`\`js\nline1\n\nline2`;
    expect(splitStreamingMarkdownBlocks(unclosedFence)).toEqual([intro, '```js\nline1\n\nline2']);

    const looseList = `- ${'列表项内容 '.repeat(30)}\n\n- item 2\n\n  continuation`;
    expect(splitStreamingMarkdownBlocks(looseList)).toEqual([looseList]);

    const refLink = `${intro}\n\nSee [guide][g].\n\n[g]: https://example.com`;
    expect(splitStreamingMarkdownBlocks(refLink)).toEqual([refLink]);
  });

  it('流式向尾块追加文本时，前序已完成块的 DOM 元素保持原引用不重建', () => {
    const prefix = `${'第一段已完成内容。'.repeat(25)}\n\n${'第二段也已经写完。'.repeat(25)}`;
    const { container, rerender } = render(
      <MarkdownBody text={`${prefix}\n\n尾段起始`} streaming={true} />
    );
    const paragraphsBefore = Array.from(container.querySelectorAll('p'));
    expect(paragraphsBefore).toHaveLength(3);
    const firstP = paragraphsBefore[0];
    const secondP = paragraphsBefore[1];

    rerender(<MarkdownBody text={`${prefix}\n\n尾段起始，继续流式输出更多字符……`} streaming={true} />);
    const paragraphsAfter = Array.from(container.querySelectorAll('p'));
    expect(paragraphsAfter).toHaveLength(3);
    expect(paragraphsAfter[0]).toBe(firstP);
    expect(paragraphsAfter[1]).toBe(secondP);
    expect(paragraphsAfter[2]?.textContent).toContain('继续流式输出更多字符');
  });
});

describe('ChatMarkdownBody 本地路径 existsCache 同步快路径', () => {
  it('同一 cwd 下路径缓存命中后，新挂载的 ChatMarkdownBody 首帧同步成链且零额外 statPaths 调用', async () => {
    const mock = currentApiMock();
    mock.override('shell.statPaths', async (paths: string[]) =>
      Object.fromEntries(paths.map((p) => [p, { exists: true, isDir: false }]))
    );
    const statMock = mock.mockOf('shell.statPaths');
    const cwd = 'E:/sync-fast-path-repo';
    const text = '请看 `src/app.ts` 的实现。';
    const onFileLink = () => {};

    // 首次挂载预热 existsCache
    const first = render(<ChatMarkdownBody text={text} cwd={cwd} onFileLink={onFileLink} />);
    await waitFor(() => {
      expect(first.container.querySelector('a.ws-file-link')).toBeTruthy();
    });
    const callsAfterWarmup = statMock.mock.calls.length;
    first.unmount();

    // 第二次挂载（模拟虚拟化滑入或切回会话）：首帧同步即有工作区文件链接，且零额外 IPC
    let second!: ReturnType<typeof render>;
    act(() => {
      second = render(<ChatMarkdownBody text={text} cwd={cwd} onFileLink={onFileLink} />);
    });
    expect(second.container.querySelector('a.ws-file-link')).toBeTruthy();
    expect(statMock.mock.calls.length).toBe(callsAfterWarmup);
    second.unmount();
  });
});
