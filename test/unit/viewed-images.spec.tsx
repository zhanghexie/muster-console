import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatMessageView } from '../../src/renderer/src/components/ChatMessageView';
import { toDisplayMessage } from '../../src/renderer/src/chatSurface/guiMessageView';
import { closeTopOverlay, resetOverlayStackForTest } from '../../src/renderer/src/keybindings/overlayStack';
import type { GuiChatMessage, GuiToolCallView } from '../../src/shared/guiWorker';

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
afterEach(resetOverlayStackForTest);

function read(id: string, path: string, status: GuiToolCallView['status'] = 'ok') {
  return { kind: 'tool' as const, tool: { id, name: 'read', input: { path }, status, viewedImagePath: path } };
}
function external(id: string, path: string, status: GuiToolCallView['status'] = 'ok') {
  return { kind: 'tool' as const, tool: { id, name: 'read_image', input: { path }, status, externalViewedImagePath: path } };
}
const first = read('first', '/work/screen 50% #1.png');
const second = read('second', 'C:\\工作区\\screen2.jpg');
const text = { kind: 'text' as const, text: '对比结果' };
function row(parts: GuiChatMessage['parts'], flags: Partial<React.ComponentProps<typeof ChatMessageView>> = {}) {
  const message = toDisplayMessage({ id: 'reply', role: 'assistant', ts: Date.now(), parts });
  return <ChatMessageView message={message} quiet {...flags} />;
}

describe('聊天读图记录', () => {
  it('Codex 区外截图按组计数，点击才加载当前这批，保留混合顺序，后到的图单独确认', () => {
    const far = external('far', 'C:\\Temp\\far.jpg');
    const near = external('near', '/tmp/near.jpg');
    const initial = [far, first, near, text, external('other', '/tmp/other.png')];
    const view = render(row(initial, { streaming: true }));
    expect(screen.getByText('已查看 3 张图片')).toBeTruthy();
    expect(screen.getByText('已查看 1 张图片')).toBeTruthy();
    expect(view.container.querySelectorAll('img')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '加载工作区外的 2 张图片' }));
    expect(screen.getAllByRole('img').map(img => img.getAttribute('alt'))).toEqual(['far.jpg', 'screen 50% #1.png', 'near.jpg']);
    expect(screen.queryByAltText('other.png')).toBeNull();
    const next = [far, first, near, external('later', '/tmp/later.png')];
    view.rerender(row(next, { streaming: true }));
    expect(screen.getByText('已查看 4 张图片')).toBeTruthy();
    expect(screen.queryByAltText('later.png')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '加载工作区外的 1 张图片' }));
    expect(screen.getByAltText('later.png')).toBeTruthy();
    view.rerender(row([far, first, near, external('later', '/tmp/replaced.png')]));
    expect(screen.queryByAltText('replaced.png')).toBeNull();
    expect(screen.getByRole('button', { name: '加载工作区外的 1 张图片' })).toBeTruthy();
  });

  it('按工具组显示成功读取的图片，保留重复读取，正文切断分组，展开工具详情不复制图片', () => {
    const view = render(row([first, { kind: 'thinking', text: '考虑' }, second, read('again', first.tool.input.path), text, read('last', '/work/c.webp')]));
    expect(view.container.querySelectorAll('.viewed-images')).toHaveLength(2);
    expect(screen.getByText('已查看 3 张图片')).toBeTruthy();
    expect(screen.getByText('已查看 1 张图片')).toBeTruthy();
    const images = screen.getAllByRole('img') as HTMLImageElement[];
    expect(images.map(img => img.alt)).toEqual(['screen 50% #1.png', 'screen2.jpg', 'screen 50% #1.png', 'c.webp']);
    expect(images[0]!.src).toBe('muster-ext://f/' + encodeURIComponent(first.tool.input.path));
    expect(decodeURIComponent(images[1]!.src)).toContain('C:/工作区/screen2.jpg');
    expect(images[0]!.getAttribute('loading')).toBe('lazy');
    expect(images[0]!.getAttribute('decoding')).toBe('async');
    fireEvent.click(view.container.querySelector('.tool-call-group-details summary')!);
    expect(view.container.querySelectorAll('.tool-card')).toHaveLength(3);
    expect(screen.getAllByRole('img')).toHaveLength(4);
  });

  it('流式追加不重开手动收起的图片，当前回合结束仍可展开，旧回合跟随活动折叠', async () => {
    const view = render(row([first], { streaming: true }));
    fireEvent.click(screen.getByText('已查看 1 张图片'));
    view.rerender(row([first, second], { streaming: true }));
    await waitFor(() => expect(screen.queryAllByRole('img')).toHaveLength(0));
    view.rerender(row([first, second, text], { activityOnly: true }));
    const summary = screen.getByText('已查看 2 张图片');
    expect(view.container.querySelector('.viewed-images-strip')).toBeNull();
    fireEvent.click(summary);
    expect(screen.getAllByRole('img')).toHaveLength(2);
    expect(view.container.querySelector('.tool-call-group')).toBeNull();
    view.rerender(row([first, second, text], { collapsedTurn: true }));
    expect(view.container.querySelector('.viewed-images')).toBeNull();
    fireEvent.click(view.container.querySelector('.turn-fold')!);
    expect(screen.getAllByRole('img')).toHaveLength(2);
  });

  it('点击打开指定图片，关闭后保留展开状态，单张加载失败只替换该图', async () => {
    const view = render(row([first, second]));
    fireEvent.click(screen.getByRole('button', { name: /screen2.jpg/ }));
    expect(screen.getByRole('dialog').querySelector('img')?.alt).toBe('screen2.jpg');
    expect(view.container.querySelector('.tool-call-group-details[open]')).toBeNull();
    act(() => { expect(closeTopOverlay()).toBe(true); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.error(screen.getByAltText('screen2.jpg'));
    expect(screen.getByRole('status').textContent).toContain('screen2.jpg');
    expect(screen.getByAltText('screen 50% #1.png')).toBeTruthy();
    expect(view.container.querySelector('.viewed-images[open]')).toBeTruthy();
  });

  it('跟随新图和解码后的宽度，用户向前翻看后保持阅读位置', () => {
    const view = render(row([first], { streaming: true }));
    const strip = view.container.querySelector<HTMLElement>('.viewed-images-strip')!;
    Object.defineProperties(strip, { clientWidth: { value: 220 }, scrollWidth: { value: 400 } });
    view.rerender(row([first, second], { streaming: true }));
    expect(strip.scrollLeft).toBe(400);
    strip.scrollLeft = 40;
    fireEvent.scroll(strip);
    const third = read('third', '/work/third.jpg');
    view.rerender(row([first, second, third], { streaming: true }));
    fireEvent.load(screen.getByAltText('third.jpg'));
    expect(strip.scrollLeft).toBe(40);
    strip.scrollLeft = 180;
    fireEvent.scroll(strip);
    fireEvent.load(screen.getByAltText('screen2.jpg'));
    expect(strip.scrollLeft).toBe(400);
    view.rerender(row([first, second, third, text], { activityOnly: true }));
    expect(view.container.querySelector('.viewed-images-strip')).toBe(strip);
  });

  it('忽略未核验入参、远程或无效引用、失败和未完成调用', () => {
    const view = render(row([
      { kind: 'tool', tool: { ...first.tool, viewedImagePath: undefined, output: '/work/fake.png' } },
      { kind: 'tool', tool: { name: 'read_image', id: 'old', status: 'ok', input: { path: '/tmp/far.jpg' } } },
      external('unc', '//server/shot.png'), external('url', 'https://example.org/s.png'), external('error', '/tmp/a.jpg', 'error'),
      read('bad', 'https://example.invalid/image.png'), read('bad2', 'data:image/png;base64,AA'),
      read('bad3', '../a.png'), read('bad4', '/a/file.txt'), read('bad5', '//host/a.png'),
      read('failed', '/a.png', 'error'), read('stopped', '/b.png', 'cancelled'), read('pending', '/a.png', 'running')
    ]));
    expect(view.container.querySelector('.viewed-images')).toBeNull();
    expect(view.container.querySelector('img')).toBeNull();
    expect(view.container.querySelector('.tool-call-group-details')).toBeTruthy();
  });
});
