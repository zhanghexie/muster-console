import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useQuickInputPhrases } from '../../src/renderer/src/components/agentComposer/useQuickInputPhrases';

vi.mock('../../src/renderer/src/keybindings/KeybindingHost', () => ({ useOverlayDismiss: () => {} }));

describe('快捷短语共享存储', () => {
  it('两个同时挂载的实例保留预存短语并同步新增、编辑和删除', () => {
    const seeded = { id: 'seed', key: '名称', value: '内容', ts: 1 };
    localStorage.setItem('muster.quick-phrases.v1', JSON.stringify([seeded]));
    const params = { value: '', applyValue: vi.fn(), setMenu: vi.fn(), editableRef: { current: null } };
    const { result } = renderHook(() => [useQuickInputPhrases(params), useQuickInputPhrases(params)] as const);
    const check = (expected: unknown) => {
      expect(result.current[0].phrases).toEqual(expected);
      expect(result.current[1].phrases).toEqual(expected);
      expect(JSON.parse(localStorage.getItem('muster.quick-phrases.v1')!)).toEqual(expected);
    };
    check([seeded]);
    const added = { id: 'added', key: '新', value: '短语', ts: 2 };
    act(() => result.current[0].setPhrases((items) => [...items, added]));
    check([seeded, added]);
    const edited = { ...added, value: '修改' };
    act(() => result.current[1].setPhrases((items) => items.map((item) => item.id === added.id ? edited : item)));
    check([seeded, edited]);
    act(() => result.current[0].setPhrases((items) => items.filter((item) => item.id !== seeded.id)));
    check([edited]);

    const external = { id: 'external', key: '外部', value: '来自另一窗口', ts: 3 };
    const newValue = JSON.stringify([external]);
    localStorage.setItem('muster.quick-phrases.v1', newValue);
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'muster.quick-phrases.v1', newValue, storageArea: localStorage }));
    });
    check([external]);
  });
  it('查询变化立即重置选中项，结果减少时夹紧选中项', () => {
    const params = { value: '', applyValue: vi.fn(), setMenu: vi.fn(), editableRef: { current: null } };
    const { result, rerender } = renderHook(({ value }) => useQuickInputPhrases({ ...params, value }), { initialProps: { value: '' } });
    act(() => result.current.setPhrases([
      { id: 'a', key: 'alpha', value: 'one', ts: 1 },
      { id: 'b', key: 'beta', value: 'two', ts: 2 },
      { id: 'c', key: 'gamma', value: 'three', ts: 3 }
    ]));
    act(() => result.current.enterCmdMode('quickInput'));
    act(() => result.current.setQipActive(2));
    act(() => result.current.setPhrases((items) => items.slice(0, 2)));
    expect(result.current.qipActive).toBe(1);
    rerender({ value: 'alpha' });
    expect(result.current.qipActive).toBe(0);
  });
});
