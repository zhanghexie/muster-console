import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, renderHook, act, cleanup, waitFor, screen, fireEvent, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AgentComposer } from '../../src/renderer/src/components/AgentComposer';
import { useComposerImages } from '../../src/renderer/src/components/agentComposer/useComposerImages';
import { ComposerImageStrip } from '../../src/renderer/src/components/ComposerImageStrip';
import { ComposerEditable } from '../../src/renderer/src/components/ComposerEditable';
import { AttachmentPolicyFields } from '../../src/renderer/src/components/settings/AttachmentPolicyFields';
import { clearAttachmentDraft } from '../../src/renderer/src/composerAttachmentDrafts';
import { clearDraft } from '../../src/renderer/src/composerDrafts';
import { StoreProvider } from '../../src/renderer/src/store';
import { addTosendItem } from '../../src/shared/composerTools';
import type { ChatImageAttachment } from '../../src/shared/types';
import { currentApiMock } from './helpers/api-mock';

describe('generic composer attachments', () => {
  it('rejects a later attachment batch when the combined draft exceeds 32 files', () => {
    const error = vi.fn();
    const { result } = renderHook(() => useComposerImages((s: string) => s, 'limit', error));
    act(() => result.current.setImages(Array.from({ length: 32 }, (_, i) => ({ id: String(i), data: 'YQ==', mimeType: 'text/plain' }))));
    act(() => result.current.addImageFiles([new File(['b'], 'extra.txt')]));
    expect(result.current.images).toHaveLength(32);
    expect(error).toHaveBeenCalledWith('一次最多发送 32 个附件');
  });
  it('keeps local documents as paths without base64 encoding and preserves them in the queue', () => {
    currentApiMock().mockOf('shell.pathForFile').mockReturnValueOnce('C:\\Temp\\local.txt');
    const { result } = renderHook(() => useComposerImages((s: string) => s, 'local'));
    act(() => result.current.addImageFiles([new File(['hello'], 'local.txt', { type: 'text/plain' })]));
    expect(result.current.images[0]).toMatchObject({ data: '', sourcePath: 'C:\\Temp\\local.txt', name: 'local.txt' });
    expect(addTosendItem([], '', 1, result.current.images)[0].images?.[0].sourcePath).toBe('C:\\Temp\\local.txt');
    expect(result.current.loading).toBe(false);
  });
  it('reads documents as attachments and preserves source path through manual queue', async () => {
    const error = vi.fn();
    const { result } = renderHook(() => useComposerImages((s: string) => s, 'one', error));
    act(() => result.current.addImageFiles([new File(['hello'], 'notes.txt', { type: 'text/plain' })]));
    await waitFor(() => expect(result.current.images).toHaveLength(1));
    expect(result.current.images[0]).toMatchObject({ name: 'notes.txt', mimeType: 'text/plain', data: 'aGVsbG8=' });
    const im = { ...result.current.images[0], sourcePath: 'C:\\Temp\\notes.txt' };
    expect(addTosendItem([], '', 1, [im])[0].images?.[0].sourcePath).toBe(im.sourcePath);
    act(() => result.current.removeImage(im.id));
    expect(result.current.images).toHaveLength(0);
    expect(error).not.toHaveBeenCalled();
  });
  it('does not attach a late FileReader result to another conversation', async () => {
    const { result, rerender } = renderHook(({ scope }) => useComposerImages((s: string) => s, scope), { initialProps: { scope: 'one' } });
    act(() => result.current.addImageFiles([new File(['hello'], 'old.txt')]));
    rerender({ scope: 'two' });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); });
    expect(result.current.images).toHaveLength(0); expect(result.current.loading).toBe(false);
  });
  it('pasting a non-image dispatches the file callback', () => {
    const onPasteFiles = vi.fn();
    render(<ComposerEditable value="" onChange={vi.fn()} onPasteFiles={onPasteFiles} />);
    const file = new File(['data'], 'report.csv', { type: 'text/csv' });
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: {
      items: [{ kind: 'file', type: file.type, getAsFile: () => file }], getData: () => ''
    } });
    expect(onPasteFiles).toHaveBeenCalledWith([file]);
  });
  it('empty native paste uses the file clipboard fallback without changing ordinary text paste', () => {
    const native = vi.fn();
    render(<ComposerEditable value="" onChange={vi.fn()} onPasteNativeFiles={native} />);
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { items: [], getData: () => '' } });
    expect(native).toHaveBeenCalledTimes(1);
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { items: [], getData: () => 'plain text' } });
    expect(native).toHaveBeenCalledTimes(1);
  });
  it('system file URI takes the native file route even when the clipboard also contains text', () => {
    const native = vi.fn();
    render(<ComposerEditable value="" onChange={vi.fn()} onPasteNativeFiles={native} />);
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: {
      items: [], types: ['text/uri-list', 'text/plain'],
      getData: (type: string) => type === 'text/uri-list' ? 'file:///tmp/a%20b.png\r\n' : 'file:///tmp/a%20b.png'
    } });
    expect(native).toHaveBeenCalledWith(true);
  });
  it('renders a removable document card without an image lightbox', async () => {
    const remove = vi.fn();
    render(<ComposerImageStrip images={[{ id: 'doc', data: '', mimeType: 'application/pdf', name: 'report.pdf', size: 1024 }]} onRemove={remove} />);
    expect(screen.queryByRole('img')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '移除附件 report.pdf' }));
    expect(remove).toHaveBeenCalledWith('doc');
  });
  it('edits native capabilities without global conversion settings', async () => {
    function Fields() { const [value, setValue] = React.useState({}); return <AttachmentPolicyFields value={value} onChange={setValue} />; }
    render(<Fields />);
    await userEvent.click(screen.getByLabelText('原生音频输入'));
    expect((screen.getByLabelText('原生音频输入') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('原生视频输入') as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByLabelText('视频最多抽帧数')).toBeNull();
    expect(screen.queryByLabelText('每条消息自动预览页数')).toBeNull();
    expect(screen.queryByLabelText('LibreOffice 路径（PPT 页面转换）')).toBeNull();
  });
});

const workspace = 'attachment-draft-workspace';
const otherWorkspace = 'attachment-draft-other-workspace';
const sessionBucket = 'agent-session:attachment-draft-one';
const otherSessionBucket = 'agent-session:attachment-draft-two';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const preview = `data:image/png;base64,${png}`;

function composer(props?: Partial<React.ComponentProps<typeof AgentComposer>>): React.JSX.Element {
  return <AgentComposer workspaceId={workspace} surfaceKind="dispatch" busy={false}
    onSend={async () => true} onClear={async () => {}} {...props} />;
}

async function mountComposer(element = composer()): Promise<RenderResult> {
  let view!: RenderResult;
  await act(async () => { view = render(element, { wrapper: StoreProvider }); });
  return view;
}

function pasteImage(name: string): void {
  const file = new File([Uint8Array.from(atob(png), byte => byte.charCodeAt(0))], name, { type: 'image/png' });
  fireEvent.paste(screen.getByRole('textbox'), { clipboardData: {
    items: [{ kind: 'file', type: file.type, getAsFile: () => file }], getData: () => ''
  } });
}

function typeInEditor(text: string): void {
  const editor = screen.getByRole('textbox');
  editor.textContent = text;
  fireEvent.input(editor);
}

function deferNextImageRead(): () => Promise<void> {
  const readAsDataURL = FileReader.prototype.readAsDataURL;
  let finish!: () => Promise<void>;
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function (this: FileReader, file) {
    finish = () => new Promise(resolve => {
      this.addEventListener('loadend', () => resolve(), { once: true });
      readAsDataURL.call(this, file);
    });
  });
  return () => finish();
}

function CreationComposer({ seed }: { seed: ChatImageAttachment[] }): React.JSX.Element {
  const [images, setImages] = React.useState(seed);
  const [loading, setLoading] = React.useState(false);
  return composer({ creation: {
    initialText: 'Seed task', attachments: { images, loading, setImages, setLoading },
    label: '任务', placeholder: '输入任务', submitLabel: '开始任务', submitDisabled: false,
    allowEmpty: false, cli: false, skillFileReference: false, targetButton: null
  } });
}

describe('AgentComposer attachment drafts', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    for (const bucket of [workspace, otherWorkspace, sessionBucket, otherSessionBucket]) {
      clearAttachmentDraft(bucket);
      clearDraft(bucket);
    }
    localStorage.removeItem(`muster.tosend.v1:${workspace}`);
  });

  it.each([
    ['dispatch', { workspaceId: workspace }, { workspaceId: otherWorkspace }],
    ['gui-session', { draftKey: sessionBucket }, { draftKey: otherSessionBucket }]
  ] as const)('restores pasted images and text only to the original %s draft', async (surfaceKind, initial, other) => {
    const initialComposer = composer({ surfaceKind, ...initial });
    const first = await mountComposer(initialComposer);
    typeInEditor('Draft text');
    pasteImage('draft.png');
    await screen.findByRole('img', { name: 'draft.png' });
    first.unmount();

    const reopened = await mountComposer(initialComposer);
    expect(screen.getByRole('textbox').textContent).toBe('Draft text');
    expect(screen.getByRole('img', { name: 'draft.png' }).getAttribute('src')).toBe(preview);
    await act(async () => reopened.rerender(composer({ surfaceKind, ...other })));
    expect(screen.getByRole('textbox').textContent).toBe('');
    expect(screen.queryByAltText('draft.png')).toBeNull();
    await act(async () => reopened.rerender(initialComposer));
    expect(screen.getByRole('textbox').textContent).toBe('Draft text');
    expect(screen.getByRole('img', { name: 'draft.png' }).getAttribute('src')).toBe(preview);
  });

  it.each(['while closed', 'after reopening'] as const)('restores a pending image read that finishes %s', async when => {
    const finish = deferNextImageRead();
    const first = await mountComposer();
    typeInEditor('Waiting for attachment');
    pasteImage('pending.png');
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true);
    first.unmount();

    if (when === 'while closed') await act(finish);
    await mountComposer();
    if (when === 'after reopening') {
      expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(true);
      await act(finish);
    }
    expect((await screen.findByRole('img', { name: 'pending.png' })).getAttribute('src')).toBe(preview);
    expect((screen.getByRole('button', { name: '发送' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('clears the sent image even when the send is acknowledged after unmount', async () => {
    let acknowledge!: (ok: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>(resolve => { acknowledge = resolve; }));
    const first = await mountComposer(composer({ onSend }));
    pasteImage('sent.png');
    await screen.findByRole('img', { name: 'sent.png' });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    expect(onSend).toHaveBeenCalledWith('', [expect.objectContaining({ name: 'sent.png', url: preview })]);
    first.unmount();

    const reopened = await mountComposer();
    expect(screen.getByRole('img', { name: 'sent.png' })).toBeTruthy();
    await act(async () => acknowledge(true));
    expect(screen.queryByRole('img', { name: 'sent.png' })).toBeNull();
    reopened.unmount();
    await mountComposer();
    expect(screen.queryByAltText('sent.png')).toBeNull();
  });

  it.each(['移除图片', '留待确认'])('writes back draft changes made by %s', async action => {
    const first = await mountComposer();
    pasteImage('removed.png');
    await screen.findByRole('img', { name: 'removed.png' });
    first.unmount();

    const reopened = await mountComposer();
    expect(screen.getByRole('img', { name: 'removed.png' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: action }));
    reopened.unmount();
    await mountComposer();
    expect(screen.queryByRole('button', { name: '移除图片' })).toBeNull();
  });

  it('accepts new images after a live draft reset and ignores a stale failed send', async () => {
    let acknowledge!: (ok: boolean) => void;
    const onSend = vi.fn(() => new Promise<boolean>(resolve => { acknowledge = resolve; }));
    await mountComposer(composer({ onSend }));
    pasteImage('old.png');
    await screen.findByRole('img', { name: 'old.png' });
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    act(() => clearAttachmentDraft(workspace));
    expect(screen.queryByRole('img', { name: 'old.png' })).toBeNull();

    pasteImage('new.png');
    await screen.findByRole('img', { name: 'new.png' });
    await act(async () => acknowledge(false));
    expect(screen.queryByAltText('old.png')).toBeNull();
    expect(screen.getByRole('img', { name: 'new.png' }).getAttribute('src')).toBe(preview);
  });

  it('keeps creation seeds with the creation dialog and outside the workspace draft', async () => {
    const first = await mountComposer();
    typeInEditor('Conversation draft');
    pasteImage('conversation.png');
    await screen.findByRole('img', { name: 'conversation.png' });
    first.unmount();

    const seed = [{ id: 'seed', name: 'seed.png', data: png, mimeType: 'image/png' }];
    const creation = await mountComposer(<CreationComposer seed={seed} />);
    expect(screen.getByRole('textbox').textContent).toBe('Seed task');
    expect(screen.getByRole('img', { name: 'seed.png' }).getAttribute('src')).toBe(preview);
    expect(screen.queryByAltText('conversation.png')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '移除图片' }));
    expect(screen.queryByRole('img', { name: 'seed.png' })).toBeNull();
    creation.unmount();

    await mountComposer();
    expect(screen.getByRole('textbox').textContent).toBe('Conversation draft');
    expect(screen.getByRole('img', { name: 'conversation.png' }).getAttribute('src')).toBe(preview);
    expect(screen.queryByAltText('seed.png')).toBeNull();
  });
});
