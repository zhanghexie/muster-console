import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MailStudy } from '../../docs/prototypes/mail-disclosure/MailStudy';
import { setInteractionPreferences } from '../../src/renderer/src/interactionPreferences';

describe('会话信件交互原型', () => {
  beforeEach(() => setInteractionPreferences({ motion: 'reduced' }));
  afterEach(() => act(() => setInteractionPreferences({ motion: 'system' })));

  it('只显示通信方向和对方，打开一封不影响另外两封，正文点击不触发收起', () => {
    const { container } = render(<MailStudy view="single" />);
    const headings = container.querySelectorAll('summary');
    const answer = screen.getByText(/117 条还在/);
    expect([...headings].map(item => item.textContent)).toEqual([
      '已发给星探 · 导出复现', '星探 · 导出复现来信', '铆钉 · 代码核查来信'
    ]);
    expect(container.querySelector('.ms-paper')).toBeNull();
    fireEvent.click(headings[1]);
    expect(screen.getByText('导出的行数跟着每页条数变化')).toBeTruthy();
    fireEvent.click(screen.getByText(/另外试了一次末页/));
    expect(container.querySelectorAll('details[open]')).toHaveLength(1);
    fireEvent.click(headings[0]);
    expect(container.querySelectorAll('details[open]')).toHaveLength(2);
    fireEvent.click(headings[1]);
    expect(screen.queryByText(/另外试了一次末页/)).toBeNull();
    expect(screen.getByText('对照筛选结果和导出的行数')).toBeTruthy();
    expect(screen.getByText(/117 条还在/)).toBe(answer);
  });

  it('合并时直接呈现最新信件，翻阅保留方向和顺序，Esc 关闭并把焦点交还给信封', () => {
    const { container } = render(<MailStudy view="group" />);
    const heading = screen.getByText('与星探、铆钉往来 3 封信').closest('summary')!;
    expect(container.querySelector('.ms-body')).toBeNull();
    fireEvent.click(heading);
    const prev = screen.getByRole('button', { name: '上一封' });
    const next = screen.getByRole('button', { name: '下一封' });
    fireEvent.click(next);
    expect(screen.getByText('导出按钮取了当前页的数据')).toBeTruthy();
    fireEvent.click(prev);
    expect(screen.getByText(/另外试了一次末页/)).toBeTruthy();
    fireEvent.click(prev);
    fireEvent.click(prev);
    expect(screen.getByText('已发给')).toBeTruthy();
    expect(screen.getByText('1 / 3')).toBeTruthy();
    fireEvent.click(next);
    expect(screen.getByText('2 / 3')).toBeTruthy();
    expect(container.querySelectorAll('.ms-body')).toHaveLength(1);
    next.focus();
    fireEvent.keyDown(next, { key: 'Escape' });
    expect(document.activeElement).toBe(heading);
    expect(container.querySelector('.ms-paper')).toBeNull();
    fireEvent.click(heading);
    expect(screen.getByText('2 / 3')).toBeTruthy();
  });

  it('信纸末端只在还有下文时渐隐，滚到末尾后结尾完整可见', () => {
    const { container } = render(<MailStudy view="single" />);
    fireEvent.click(container.querySelectorAll('summary')[1]);
    const body = container.querySelector<HTMLElement>('.ms-body')!;
    Object.defineProperties(body, { clientHeight: { value: 160 }, scrollHeight: { value: 480 } });
    fireEvent.scroll(body);
    expect(body.dataset.fadeTop).toBe('false');
    expect(body.dataset.fadeBottom).toBe('true');
    body.scrollTop = 320;
    fireEvent.scroll(body);
    expect(body.dataset.fadeTop).toBe('true');
    expect(body.dataset.fadeBottom).toBe('false');
  });
});
