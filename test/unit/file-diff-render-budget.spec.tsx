import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const { tokenizedRows } = vi.hoisted(() => ({ tokenizedRows: [] as number[] }));
vi.mock('react-diff-view', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-diff-view')>();
  return {
    ...actual,
    tokenize: (...args: Parameters<typeof actual.tokenize>) => {
      tokenizedRows.push(args[0].reduce((sum, hunk) => sum + hunk.changes.length, 0));
      return actual.tokenize(...args);
    }
  };
});

import { FileDiffView } from '../../src/renderer/src/panels/FileDiffView';

function largeDiff(label: string): string {
  return [
    `diff --git a/${label}.txt b/${label}.txt`,
    'index 111..222 100644',
    `--- a/${label}.txt`,
    `+++ b/${label}.txt`,
    '@@ -1,1500 +1,1500 @@',
    ...Array.from({ length: 1500 }, (_, i) => ` ${label} first ${i}`),
    '@@ -1600,700 +1600,700 @@',
    ...Array.from({ length: 700 }, (_, i) => ` ${label} second ${i}`)
  ].join('\n');
}

describe('FileDiffView render budget', () => {
  it('does not tokenize an expanded previous diff budget when diffText changes', () => {
    tokenizedRows.length = 0;
    const { rerender } = render(<FileDiffView diffText={largeDiff('first')} />);
    expect(tokenizedRows).toEqual([1500]);
    fireEvent.click(screen.getByRole('button', { name: '展开剩余 700 行' }));
    expect(tokenizedRows).toEqual([1500, 2200]);

    tokenizedRows.length = 0;
    rerender(<FileDiffView diffText={largeDiff('second')} />);
    expect(tokenizedRows).toEqual([1500]);
    expect(screen.getByRole('button', { name: '展开剩余 700 行' })).toBeTruthy();
  });
});
