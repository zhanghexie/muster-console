import React from 'react';
import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CanvasNode, StickyNode } from '../../src/renderer/src/panels/freeCanvas/nodeCards';

it.each(['note', 'sticky'] as const)('%s 编辑器挂载聚焦，内容更新不抢回焦点', kind => {
  const noop = vi.fn();
  const renderEditor = (value: string, editing = true) => kind === 'note'
    ? <CanvasNode item={{ id: 's', name: '会话', runtimeLabel: 'Agent', status: 'idle', zoneId: '', isActive: false }}
        x={0} y={0} selected={false} zoomHint="" note={value} editing={editing} editValue={value} notePlaceholder="备注"
        onNoteChange={noop} onNoteCommit={noop} onNoteCancel={noop} />
    : <StickyNode sticky={{ id: 't', x: 0, y: 0, text: value }} selected={false} editing={editing} editValue={value}
        placeholder="便签" startLabel="开始" hint="" onChange={noop} onCommit={noop} onCancel={noop} onStartTask={noop} />;
  const source = '检查 **焦点** 和 `Tab` [说明](https://example.org)';
  const view = render(renderEditor(source, false));
  expect(view.container.querySelector('strong')?.textContent).toBe('焦点');
  expect(view.container.querySelector('code')?.textContent).toBe('Tab');
  expect(view.container.querySelector('a')).toBeNull();
  view.rerender(renderEditor(source));
  const input = screen.getByRole('textbox') as HTMLTextAreaElement;
  expect(input.value).toBe(source);
  expect(document.activeElement).toBe(input);
  const other = document.createElement('button'); document.body.appendChild(other);
  try {
    other.focus();
    view.rerender(renderEditor('two'));
    expect(document.activeElement).toBe(other);
  } finally { other.remove(); }
});
