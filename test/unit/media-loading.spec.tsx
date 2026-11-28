import React from 'react';
import { it, expect } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FileMediaPreview } from '../../src/renderer/src/components/FileMediaPreview';
import { currentApiMock } from './helpers/api-mock';

it.each(['load', 'error', 'stat-error'] as const)('图片预览 %s 都结束等待', async result => {
  currentApiMock().override('fs.stat', async () => {
    if (result === 'stat-error') throw new Error('stat offline');
    return { ok: true, isFile: true, size: 50 };
  });
  const { container } = render(<FileMediaPreview workspaceId="w" path="a.png" kind="image" />);
  expect(container.querySelectorAll('.brand-loader')).toHaveLength(1);
  await act(async () => {});
  if (result === 'load') fireEvent.load(screen.getByRole('img'));
  if (result === 'error') fireEvent.error(screen.getByRole('img'));
  await waitFor(() => expect(container.querySelector('.brand-loader')).toBeNull());
  if (result !== 'load') expect(screen.getByText('无法预览')).toBeTruthy();
});

it('切换源文件后忽略迟到的旧 stat，媒体错误也只属于原文件', async () => {
  const pending: Array<(result: { ok: true; isFile: true; size: number }) => void> = [];
  currentApiMock().override('fs.statRef', () => new Promise(resolve => { pending.push(resolve); }));
  const view = render(<FileMediaPreview workspaceId="w" rootId="a" path="old.png" kind="image" />);
  fireEvent.error(screen.getByRole('img'));
  expect(screen.getByText('图片加载失败')).toBeTruthy();
  view.rerender(<FileMediaPreview workspaceId="w" rootId="b" path="new.png" kind="image" />);
  expect(screen.queryByText('图片加载失败')).toBeNull();
  await act(async () => { pending[1]({ ok: true, isFile: true, size: 20 }); });
  await act(async () => { pending[0]({ ok: true, isFile: true, size: 0 }); });
  expect(screen.queryByText('文件为空（0 字节），无法播放或预览')).toBeNull();
  expect(screen.getByRole('img').getAttribute('alt')).toBe('new.png');
});
