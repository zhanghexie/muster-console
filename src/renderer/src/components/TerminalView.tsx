import React from 'react';
import { useUiStore } from '../store';
import { TerminalScanOverlay } from './TerminalScanOverlay';
import { TerminalScanCapsule } from './TerminalScanCapsule';
import { useTerminalSession, type TerminalSessionOptions } from '../terminal/useTerminalSession';
import '@xterm/xterm/css/xterm.css';

export type { TerminalScanPoint, TerminalScanRequest } from '../terminal/useTerminalSession';

interface Props extends TerminalSessionOptions {
  onScanEscape?: () => boolean;
  header?: React.ReactNode;
  emptyHint?: React.ReactNode;
  /** 分屏模式下的占位矩形（相对 center-panel）；单开模式缺省走 CSS inset:0 */
  style?: React.CSSProperties;
}

/**
 * 单个终端会话的 xterm 视图。切页用 CSS 隐藏，xterm 保持挂载。
 */
export const TerminalView = React.memo(function TerminalView({ style, onScanEscape, header, emptyHint, ...options }: Props): React.JSX.Element {
  const { sessionId, workspaceId, linkSessionId, visible, onScanControl } = options;
  const { flashTip, requestOpenWorkspaceFile } = useUiStore();
  const {
    wrapRef, containerRef, linkOwner, scanOpen, scanPending, scanHits, scanSnapshot, scanOrigin,
    scanEpoch, closeScan, requestScan, onPointerDownCapture
  } = useTerminalSession(options, flashTip);

  return (
    <div
      className={`terminal-wrap xfade xfade-instant${visible ? ' is-shown' : ''}`}
      style={style}
      ref={wrapRef}
      data-session-id={sessionId}
      data-drag-source="terminal"
      data-sel-native=""
      onPointerDownCapture={onPointerDownCapture}
    >
      {header}
      <div ref={containerRef} className="terminal-container" />
      {emptyHint}
      {/* 右侧 Fit 余量垫条：颜色/宽度由 syncTerminalPadBackground 跟右缘 TUI 写入 */}
      <div className="terminal-pad-side" aria-hidden="true" />
      {/* 划词浮条与「爆炸」浮层由全局 SelectionMenuHost 渲染（selectionMenuController 上报） */}
      {scanOpen ? (
        <TerminalScanOverlay
          key={scanEpoch}
          hits={scanHits!}
          snapshot={scanSnapshot}
          origin={scanOrigin}
          onClose={closeScan}
          autoFocus={!onScanControl}
          onEscape={() => { if (!onScanEscape?.()) closeScan(); }}
          onTip={flashTip}
          linkOwner={linkOwner}
          onPreviewFile={(absPath, line, col) => {
            requestOpenWorkspaceFile({ path: absPath, line, col, scope: 'session', ownerWorkspaceId: workspaceId, ownerSessionId: linkSessionId ?? sessionId });
          }}
        />
      ) : null}
      {!onScanControl ? <TerminalScanCapsule sessionId={sessionId} visible={visible} active={scanOpen || scanPending}
        viewRef={wrapRef} onScan={requestScan}/> : null}
    </div>
  );
});

