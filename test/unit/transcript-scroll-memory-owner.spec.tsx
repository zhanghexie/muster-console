import React, { useRef, useState } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useTranscriptScrollMemory } from '../../src/renderer/src/chatSurface/useTranscriptScrollMemory';
import { rememberTranscriptScroll, resetTranscriptScrollMemoryForTest, takeTranscriptScroll, type TranscriptScrollMemory } from '../../src/renderer/src/chatSurface/transcriptScrollMemory';

it('keeps a pending reading position through StrictMode resource replay', () => {
  resetTranscriptScrollMemoryForTest();
  const memory = { top: 900, clipExtra: 240, anchorMid: 'm5', anchorOffset: 10 };
  rememberTranscriptScroll('strict-reading', memory);
  function View() {
    const [node, setNode] = useState<HTMLDivElement | null>(null);
    const [clipExtra, setClipExtra] = useState(0);
    const pendingRestore = useRef<TranscriptScrollMemory | null>(null);
    const stickBottom = useRef(true);
    useTranscriptScrollMemory({ node, sessionId: 'strict-reading', clipExtra, interactionActive: true,
      pendingRestore, stickBottom, setClipExtra, atBottom: () => true });
    return <div ref={setNode}/>;
  }
  const view = render(<React.StrictMode><View/></React.StrictMode>);
  expect(takeTranscriptScroll('strict-reading')).toEqual(memory);
  view.unmount();
  resetTranscriptScrollMemoryForTest();
});

it('does not erase the previous reading position when the same node switches sessions', () => {
  resetTranscriptScrollMemoryForTest();
  let atBottom = false;
  function View({ sessionId }: { sessionId: string }) {
    const [node, setNode] = useState<HTMLDivElement | null>(null);
    const [clipExtra, setClipExtra] = useState(0);
    const pendingRestore = useRef<TranscriptScrollMemory | null>(null);
    const stickBottom = useRef(true);
    const remember = useTranscriptScrollMemory({ node, sessionId, clipExtra, interactionActive: true,
      pendingRestore, stickBottom, setClipExtra, atBottom: () => atBottom });
    return <div ref={setNode} onScroll={event => remember(event.currentTarget)}/>;
  }
  const view = render(<View sessionId="old"/>);
  const node = view.container.firstElementChild as HTMLDivElement;
  node.scrollTop = 500;
  fireEvent.scroll(node);
  expect(takeTranscriptScroll('old')?.top).toBe(500);
  atBottom = true;
  view.rerender(<View sessionId="new"/>);
  expect(takeTranscriptScroll('old')?.top).toBe(500);
  view.unmount();
  resetTranscriptScrollMemoryForTest();
});
