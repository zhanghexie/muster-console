/**
 * Codex `image_generation` 工具卡内联缩略图（组件级）。
 *
 * 守卫三件事：本地生成图片走只读媒体通道渲染缩略图并可点开放大；
 * 路径不可渲染 / 图片读取失败时退回同尺寸占位并给出路径（不静默）；
 * 缩略图点击不能连带触发工具卡 summary 的展开收起。
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (s: string) => s }) }));

import { ToolImagePreview } from '../../src/renderer/src/components/ToolImagePreview';
import { closeTopOverlay, overlayDepth, resetOverlayStackForTest } from '../../src/renderer/src/keybindings/overlayStack';

const PNG = 'C:\\Users\\admin\\.codex\\generated_images\\shot.png';

afterEach(() => {
  cleanup();
  resetOverlayStackForTest();
});

function thumb(): HTMLElement {
  return document.querySelector('.tool-image-thumb') as HTMLElement;
}

describe('ToolImagePreview 缩略图', () => {
  it('渲染本地生成图片的缩略图，走只读媒体通道且懒加载', () => {
    render(<ToolImagePreview path={PNG} prompt="四只像素小人" />);
    const img = screen.getByRole('img', { name: '四只像素小人' }) as HTMLImageElement;
    expect(img.getAttribute('src')).toMatch(/^muster-ext:\/\/f\//);
    // 路径按 / 规范化后整体编码，Windows 反斜杠不会漏进 URL
    expect(decodeURIComponent(img.getAttribute('src') ?? '')).toContain('Users/admin/.codex/generated_images/shot.png');
    expect(img.getAttribute('loading')).toBe('lazy');
    expect(img.getAttribute('decoding')).toBe('async');
    // 缩略图本身是按钮：键盘可聚焦、点击才放大
    expect(thumb().tagName).toBe('BUTTON');
    expect(screen.getByRole('button', { name: '点击查看大图' })).toBe(thumb());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('无 prompt 时用默认替代文本', () => {
    render(<ToolImagePreview path={PNG} />);
    expect(screen.getByRole('img', { name: '生成的图片' })).toBeTruthy();
  });

  it('点击缩略图打开大图查看器，Esc 关闭回到缩略图', async () => {
    render(<ToolImagePreview path={PNG} prompt="四只像素小人" />);
    fireEvent.click(thumb());
    expect(screen.getByRole('dialog', { name: '图片查看' })).toBeTruthy();
    expect(overlayDepth()).toBe(1);

    let closed = false;
    act(() => {
      closed = closeTopOverlay();
    });
    expect(closed).toBe(true);
    // 退场由 usePresence 驱动：对话框先不可见，动画结束才卸载
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '图片查看' })).toBeNull());
    expect(thumb()).toBeTruthy();
  });

  it('点击缩略图不冒泡到工具卡（不展开/收起详情）', () => {
    const outer = vi.fn();
    render(
      <div onClick={outer}>
        <ToolImagePreview path={PNG} />
      </div>
    );
    fireEvent.click(thumb());
    expect(outer).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: '图片查看' })).toBeTruthy();
  });

  it('图片读取失败退回占位并给出路径，不再保留 img', () => {
    render(<ToolImagePreview path={PNG} />);
    const img = screen.getByRole('img', { name: '生成的图片' });
    fireEvent.error(img);
    expect(screen.queryByRole('img', { name: '生成的图片' })).toBeNull();
    const fallback = screen.getByRole('status');
    expect(fallback.className).toBe('tool-image-preview-fallback');
    expect(fallback.textContent).toContain('图片不存在或无法读取');
    expect(fallback.querySelector('.tool-image-preview-path')?.textContent).toBe(PNG);
  });

  it('路径不可渲染（远程地址/相对路径）直接占位，不发起任何 img 加载', () => {
    for (const path of ['https://example.com/a.png', 'a.png']) {
      const { unmount } = render(<ToolImagePreview path={path} />);
      expect(screen.queryByRole('img')).toBeNull();
      expect(screen.getByRole('status').querySelector('.tool-image-preview-path')?.textContent).toBe(path);
      unmount();
    }
  });
});