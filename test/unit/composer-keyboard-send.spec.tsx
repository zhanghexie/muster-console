import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { StoreProvider } from '../../src/renderer/src/store';
import { replaceDraft } from '../../src/renderer/src/composerDrafts';
import { clearAttachmentDraft, composerAttachmentDraft } from '../../src/renderer/src/composerAttachmentDrafts';
import { parseTosendList } from '../../src/shared/composerTools';
import type { SendNowResult } from '../../src/shared/chatSurface';
import { currentApiMock } from './helpers/api-mock';

type Props = React.ComponentProps<typeof AgentComposer>;
const bucket = 'keyboard-send-regression';
const manualKey = `muster.tosend.v1:${bucket}`;
const manualItem = { id: 'manual-original', text: '保留的手动消息', ts: 1 };

function setup(overrides: Partial<Props> = {}) {
  const onSend = vi.fn(async () => true);
  const onSendNow = vi.fn(async (_text: string): Promise<SendNowResult> => 'steered');
  const onSendNowFallback = vi.fn(async (_text: string, _method: 'mail' | 'interrupt') => true);
  render(<StoreProvider><AgentComposer workspaceId={bucket} draftKey={bucket} surfaceKind="gui-session"
    busy onClear={async () => {}} onSend={onSend} onSendNow={onSendNow}
    onSendNowFallback={onSendNowFallback} {...overrides} /></StoreProvider>);
  const editor = screen.getByRole('textbox');
  const type = (text: string) => { editor.textContent = text; fireEvent.input(editor); };
  const enter = (modifiers: Record<string, boolean | number> = {}) => fireEvent.keyDown(editor, { key: 'Enter', ...modifiers });
  return { editor, type, enter, onSend, onSendNow, onSendNowFallback };
}

beforeEach(() => {
  localStorage.clear();
  replaceDraft(bucket, '');
  clearAttachmentDraft(bucket);
  Element.prototype.scrollIntoView ??= () => {};
  document.execCommand ??= () => false;
});

describe('输入框发送快捷键', () => {
  it('忙时 Enter 插话，即使手动队列已有条目也不把新消息加入清单', async () => {
    localStorage.setItem(manualKey, JSON.stringify([manualItem]));
    const app = setup();
    app.type('当前回合改做这个'); app.enter();
    await waitFor(() => expect(app.onSendNow).toHaveBeenCalledWith('当前回合改做这个'));
    await waitFor(() => expect(app.editor.textContent).toBe(''));
    expect(app.onSend).not.toHaveBeenCalled();
    expect(parseTosendList(localStorage.getItem(manualKey))).toEqual([manualItem]);
  });

  it('忙时显示发送按钮的表面，点击发送与 Enter 一样尝试插话', async () => {
    const app = setup(); app.type('点发送插话');
    const send = screen.getByRole('button', { name: '发送' });
    expect(send.title).toMatch(/Enter 插话.*(?:Ctrl|⌘)\+Enter 加入自动队列/);
    fireEvent.click(send);
    await waitFor(() => expect(app.editor.textContent).toBe(''));
    expect(app.onSendNow).toHaveBeenCalledExactlyOnceWith('点发送插话');
    expect(app.onSend).not.toHaveBeenCalled();
  });

  it('调度插话已回落到队尾时清草稿、提示并避免重复提交', async () => {
    const app = setup({ surfaceKind: 'dispatch', onSendNowFallback: undefined });
    app.onSendNow.mockResolvedValueOnce('queued');
    app.type('等待调度继续'); app.enter();
    await waitFor(() => expect(app.editor.textContent).toBe(''));
    expect(app.onSendNow).toHaveBeenCalledExactlyOnceWith('等待调度继续');
    expect(app.onSend).not.toHaveBeenCalled();
    expect(currentApiMock().mockOf('notify.toast')).toHaveBeenCalledWith({ text: '当前回合不接受插话，已加入排队末尾' });
  });

  it.each(['ctrlKey', 'metaKey'])('%s+Enter 沿普通发送进入自动队列', async modifier => {
    const app = setup(); app.type('自动排队'); app.enter({ [modifier]: true });
    await waitFor(() => expect(app.onSend).toHaveBeenCalledWith('自动排队', undefined));
    expect(app.onSendNow).not.toHaveBeenCalled();
  });

  it.each(['ctrlKey', 'metaKey'])('%s+Enter 保留手动队列非空时的分流', async modifier => {
    localStorage.setItem(manualKey, JSON.stringify([manualItem]));
    const app = setup(); app.type('新增待确认'); app.enter({ [modifier]: true });
    await waitFor(() => expect(parseTosendList(localStorage.getItem(manualKey)).map(item => item.text))
      .toEqual([manualItem.text, '新增待确认']));
    expect(app.onSend).not.toHaveBeenCalled(); expect(app.onSendNow).not.toHaveBeenCalled();
  });

  it.each([{ busy: false }, { pendingQuestion: true }, { onSendNow: undefined }, { surfaceKind: 'dispatch' as const, schedulerBackground: true }])(
    '空闲、待答、后台处理或没有插话入口时 Enter 保留普通发送路径：%j', async overrides => {
      const app = setup(overrides); app.type('普通消息'); app.enter();
      await waitFor(() => expect(app.onSend).toHaveBeenCalledWith('普通消息', undefined));
      expect(app.onSendNow).not.toHaveBeenCalled();
    }
  );

  it.each(['附图消息', ''])('忙时 Enter 保留附件并走普通发送：%j', async text => {
    const image = { id: 'keyboard-image', data: 'aGVsbG8=', mimeType: 'image/png', name: 'test.png' };
    composerAttachmentDraft(bucket).images = [image];
    const app = setup(); app.type(text); app.enter();
    await waitFor(() => expect(app.onSend).toHaveBeenCalledWith(text, [image]));
    expect(app.onSendNow).not.toHaveBeenCalled();
    await waitFor(() => expect(composerAttachmentDraft(bucket).images).toEqual([]));
  });

  it('Shift+Enter 与 IME 确认候选不发送', async () => {
    const app = setup();
    await act(async () => {
      app.type('正在编辑');
      app.enter({ shiftKey: true }); app.enter({ isComposing: true }); app.enter({ keyCode: 229 });
    });
    expect(app.onSend).not.toHaveBeenCalled(); expect(app.onSendNow).not.toHaveBeenCalled();
  });

  it('插话受理期间重复 Enter 不重发，成功后保留新草稿', async () => {
    let accept!: (result: 'steered') => void;
    const sendNow = vi.fn(() => new Promise<'steered'>(resolve => { accept = resolve; }));
    const app = setup({ onSendNow: sendNow });
    await act(async () => { app.type('本次插话'); app.enter(); app.enter(); app.enter({ repeat: true }); });
    expect(sendNow).toHaveBeenCalledExactlyOnceWith('本次插话');
    app.type('下一条草稿');
    await act(async () => accept('steered'));
    expect(app.editor.textContent).toBe('下一条草稿');
  });

  it('不支持插话时打开既有兜底弹窗，取消保留草稿', async () => {
    const app = setup(); app.onSendNow.mockResolvedValueOnce('unsupported');
    app.type('保留这条'); app.enter();
    const dialog = await screen.findByRole('dialog', { name: '当前引擎不支持立即插话' });
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(app.editor.textContent).toBe('保留这条');
    expect(app.onSendNowFallback).not.toHaveBeenCalled(); expect(app.onSend).not.toHaveBeenCalled();
  });

  it.each([['mail', '发到 AI 邮箱'], ['interrupt', '中断后发送']] as const)(
    '%s 兜底使用发送时展开的正文，受理后保留新草稿', async (method, label) => {
      let accept!: (result: boolean) => void;
      const fallback = vi.fn(() => new Promise<boolean>(resolve => { accept = resolve; }));
      const resolveSendNowText = vi.fn((text: string) => `展开后的正文：${text}`);
      const app = setup({ onSendNowFallback: fallback, resolveSendNowText });
      app.onSendNow.mockResolvedValueOnce('unsupported');
      app.type('原始批注'); app.enter();
      const dialog = await screen.findByRole('dialog');
      expect(app.onSendNow).toHaveBeenCalledWith('展开后的正文：原始批注');
      app.type('另一条新草稿');
      fireEvent.click(within(dialog).getByRole('button', { name: label }));
      await waitFor(() => expect(fallback).toHaveBeenCalledWith('展开后的正文：原始批注', method));
      await act(async () => accept(true));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(app.editor.textContent).toBe('另一条新草稿');
      expect(app.onSend).not.toHaveBeenCalled();
    }
  );

  it('插话失败保留草稿供重试', async () => {
    const app = setup(); app.onSendNow.mockResolvedValueOnce('failed');
    app.type('重试这条'); app.enter();
    await waitFor(() => expect(app.onSendNow).toHaveBeenCalledTimes(1));
    expect(app.editor.textContent).toBe('重试这条');
    expect(app.onSend).not.toHaveBeenCalled();
  });
});
