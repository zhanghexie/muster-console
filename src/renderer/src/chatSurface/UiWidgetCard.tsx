import { useTimeoutAfter } from '../hooks/useTimeoutAfter';
import { useDomEvent } from '../hooks/useDomEvent';
import { useIntersectionVisibility } from '../hooks/useIntersectionVisibility';
import { useIpcEvent } from '../hooks/useIpcEvent';
/**
 * ma-ui 部件卡（智能界面 M2 GUI 呈现层）：聊天 markdown 里 ui.render 产物链接
 * （…/agent-sessions/<sessionId>/ui/<n>-<slug>.<inline|browser>.html）的渲染层。
 * Markdown 插件把产物链接提升为独立块；工具兜底输出也共用本组件。
 * 本文件只管三种呈现：
 * - inline：muster-ext:// iframe（sandbox=allow-scripts）直接挂载，加载监督走宿主桥——
 *   v2 的 render 回执确认成功，resize 只报告自然高度；降级/错误/超时可重试。
 * - browser：标题链接卡，点击 browser.open 在网页区打开；
 * - followup（M5）：部件回填动作 → 派发 ma-ui-followup 全局事件（带卡片元素），
 *   由 ChatSurfaceView 监听并调用 requestComposerInsert 填入输入框。
 * 宿主桥消息契约见 shared/uiWidgetProtocol.ts 与 main/uiRuntime/bridge.js。
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import type { UiArtifactLinkMatch } from '../../../shared/uiArtifactLink';
import { buildExternalFileUrl } from '../../../shared/filePreview';
import { usePresence } from '../components/motion';
import { IconSliders } from '../components/icons';
import { useUiWidgetBridge } from './useUiWidgetBridge';
import { ChatLinkOwnerContext } from './chatLinkOwner';
export { UI_FOLLOWUP_EVENT, type UiFollowupDetail } from './uiWidgetEvents';

/** 自然高度：占位仅用于首帧，收到内容高度后不以窗口大小截断。 */
const DEFAULT_HEIGHT = 96;
/** 桥活体信号等待上限。懒挂载后同时建 iframe 的数量有限，10s 只兜「真死」
 *  （文件缺失/协议失败——错误页永不发 __ma 消息）；实测教训：10+ 卡并发时
 *  沙箱 iframe 各占渲染进程、生成排队，4s 会误杀排在后面的活卡 */
const LOAD_ACK_TIMEOUT_MS = 10000;
/** A live bridge gets one bounded recheck before a missing render becomes a failure. */
const LOAD_RECHECK_TIMEOUT_MS = 2000;
/** 已渲染活跃部件的运行期心跳周期与无响应熔断阈值（仅可见且未收起时启用；后台/隐藏不误杀）。 */
export const WIDGET_HEARTBEAT_INTERVAL_MS = 6000;
export const WIDGET_HEARTBEAT_TIMEOUT_MS = 4000;
/** 懒挂载预载带：滚入视口前 200px 就开始建 iframe，滚动时不易露骨架 */
const LAZY_ROOT_MARGIN = '200px';

function baseName(path: string): string {
  return path.split('/').pop() || path;
}

function clampHeight(h: number): number {
  const safe = Number.isFinite(h) ? Math.round(h) : DEFAULT_HEIGHT;
  return Math.max(safe, 1);
}

type LoadState = 'loading' | 'alive' | 'failed';

function openInBrowserPane(url: string, owner: { workspaceId?: string; sessionId?: string; scope?: 'workspace' | 'session' }): void {
  void window.api.browser.open({ url, ...(owner.workspaceId ? { workspaceId: owner.workspaceId } : {}), ...(owner.sessionId ? { sessionId: owner.sessionId } : {}), ...(owner.scope ? { scope: owner.scope } : {}) }).catch((err) => console.warn('[ma-ui] browser.open failed', err));
}

export function UiWidgetCard({
  match,
  sessionPage = false,
  presentationVisible = true,
  onSessionDraft,
  children
}: {
  match: UiArtifactLinkMatch;
  sessionPage?: boolean;
  presentationVisible?: boolean;
  onSessionDraft?: (sessionId: string, text: string) => void;
  children?: React.ReactNode;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const owner = React.useContext(ChatLinkOwnerContext);
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const [loadAttempt, setLoadAttempt] = React.useState(0);
  const [ack, setAck] = React.useState<{ attempt: number; active: boolean; phase: 'initial' | 'probe' | 'done' }>({ attempt: loadAttempt, active: false, phase: 'initial' });
  const [heartbeatCapable, setHeartbeatCapable] = React.useState(false);
  const [heartbeat, setHeartbeat] = React.useState<{ attempt: number; seq: number; phase: 'idle' | 'awaiting' }>({ attempt: loadAttempt, seq: 0, phase: 'idle' });
  const [viewportVisible, setViewportVisible] = React.useState(() => typeof IntersectionObserver === 'undefined');
  const [docVisible, setDocVisible] = React.useState(() => typeof document === 'undefined' ? true : !document.hidden);
  const [loadState, setLoadState] = React.useState<LoadState>(
    match.mode === 'browser' ? 'alive' : 'loading'
  );
  const [height, setHeight] = React.useState(DEFAULT_HEIGHT);
  const [error, setError] = React.useState('');
  const errorRef = React.useRef('');
  const [inView, setInView] = React.useState(false);
  const visibleRef = React.useRef(false);
  const statusRef = React.useRef<'mounted' | 'rendered' | 'failed' | 'degraded'>('mounted');
  const widget = useUiWidgetBridge(match.path, cardRef, iframeRef, loadAttempt, sessionPage, onSessionDraft,
    { mode: match.mode, inView, presentationVisible, error, statusRef, visibleRef });
  const presence = usePresence(!widget.collapsed);
  const contentId = React.useId();
  const presentationVisibleRef = React.useRef(presentationVisible);
  React.useLayoutEffect(() => {
    presentationVisibleRef.current = presentationVisible;
    if (!presentationVisible) visibleRef.current = false;
  }, [presentationVisible]);
  const url = React.useMemo(() => buildExternalFileUrl(match.path), [match.path]);
  const file = baseName(match.path);

  // 懒挂载（实测教训：一条消息 10+ 个沙箱 iframe 各占渲染进程，全量常驻既排队误杀又浪费）：
  // 卡片滚入视口（带预载带）才创建 iframe；无 IntersectionObserver 环境（jsdom/降级）直接挂。
  useIntersectionVisibility(cardRef, match.mode === 'inline' && !inView, visible => { if (visible) setInView(true); }, LAZY_ROOT_MARGIN);
  useIntersectionVisibility(cardRef, match.mode === 'inline' && presentationVisible && typeof IntersectionObserver !== 'undefined', visible => {
    if (!presentationVisibleRef.current) return;
    visibleRef.current = visible;
    setViewportVisible(visible);
    widget.receipt(statusRef.current, visible, error);
  });
  useDomEvent(typeof document !== 'undefined' ? document : null, 'visibilitychange', () => {
    setDocVisible(!document.hidden);
  });

  useIpcEvent('uiWidget:updated', event => {
    if (event.path.replace(/\\/g, '/').toLowerCase() !== match.path.replace(/\\/g, '/').toLowerCase()) return;
    setLoadState('loading'); setError(''); errorRef.current = ''; statusRef.current = 'mounted';
    setLoadAttempt(value => value + 1);
  });

  // 宿主桥消息：resize/stats（活体信号 + 高度协商）与 followup 回填。
  // 只认自家 iframe 发出的（e.source 校验），别的部件/扩展窗口的消息不串。
  const bridgeSeen = React.useRef(false);
  const bridgeActive = match.mode === 'inline' && inView && widget.loaded;
  const markAlive = (): void => {
    setAck(value => ({ ...value, phase: 'done' }));
    setLoadState('alive');
  };
  useDomEvent(bridgeActive ? window : null, 'message', (e: MessageEvent): void => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const data = e.data as Record<string, any> | null;
      if (!data || data.__ma !== true || data.v !== 2) return;
      bridgeSeen.current = true;
      // 收到任意合法桥回执或 pong 都证明 iframe 事件循环存活，复位运行期看门狗。
      if (data.type === 'ready' && data.heartbeat === true) {
        setHeartbeatCapable(true);
      }
      if (data.type === 'pong') {
        setHeartbeatCapable(true);
        setHeartbeat(cur => (cur.phase === 'awaiting' && (data.seq === undefined || data.seq === cur.seq)
          ? { attempt: cur.attempt, seq: cur.seq, phase: 'idle' }
          : cur));
        return;
      }
      if (heartbeat.phase === 'awaiting') {
        setHeartbeat(cur => (cur.phase === 'awaiting'
          ? { attempt: cur.attempt, seq: cur.seq, phase: 'idle' }
          : cur));
      }
      if (widget.process(data)) return;
      // Invalid input is editable inside the same frame. Fatal script errors still use the failure card.
      if (data.recoverable === true && (data.type === 'diagnostic' || data.type === 'render' && data.status === 'degraded')) {
        markAlive(); statusRef.current = 'degraded';
        const message = typeof data.message === 'string' ? data.message.slice(0, 1000) : '';
        errorRef.current = message; setError(message); widget.receipt('degraded', visibleRef.current, message, data.diagnostics);
        return;
      }
      if (data.type === 'error' || data.status === 'failed' || data.status === 'degraded' ||
        (typeof data.stats?.degraded === 'number' && data.stats.degraded > 0)) {
        setAck(value => ({ ...value, phase: 'done' }));
        const message = typeof data.message === 'string' && data.message ? data.message.slice(0, 1000) : errorRef.current || '内容渲染失败';
        errorRef.current = message;
        setError(message);
        setLoadState('failed');
        statusRef.current = data.status === 'degraded' ? 'degraded' : 'failed';
        widget.receipt(statusRef.current, visibleRef.current, message);
        return;
      }
      if (data.type === 'render' && data.status === 'rendered') {
        markAlive();
        errorRef.current = ''; setError('');
        statusRef.current = 'rendered';
        widget.receipt('rendered', visibleRef.current);
        return;
      }
      if (data.type === 'resize') {
        setHeight(clampHeight(typeof data.height === 'number' ? data.height : DEFAULT_HEIGHT));
        return;
      }
  });
  if (ack.attempt !== loadAttempt || ack.active !== bridgeActive) {
    setAck({ attempt: loadAttempt, active: bridgeActive, phase: 'initial' });
    bridgeSeen.current = false;
    if (heartbeatCapable) setHeartbeatCapable(false);
  }
  const watchdogActive = bridgeActive && loadState === 'alive' && heartbeatCapable && presentationVisible && viewportVisible && docVisible && !widget.collapsed;
  if (heartbeat.attempt !== loadAttempt || (!watchdogActive && heartbeat.phase !== 'idle')) {
    setHeartbeat(cur => ({ attempt: loadAttempt, seq: cur.attempt === loadAttempt ? cur.seq + 1 : 0, phase: 'idle' }));
  }
  useTimeoutAfter(bridgeActive && ack.active && ack.attempt === loadAttempt && ack.phase !== 'done' ? (ack.phase === 'initial' ? LOAD_ACK_TIMEOUT_MS : LOAD_RECHECK_TIMEOUT_MS) : null, () => {
    if (ack.phase === 'initial' && bridgeSeen.current) {
      iframeRef.current?.contentWindow?.postMessage({ __ma: true, type: 'probe' }, '*');
      setAck(value => ({ ...value, phase: 'probe' }));
      return;
    }
    errorRef.current = '内容加载超时';
    setError(errorRef.current); setLoadState('failed'); statusRef.current = 'failed';
    widget.receipt('failed', visibleRef.current, errorRef.current);
    setAck(value => ({ ...value, phase: 'done' }));
  }, `${loadAttempt}:${ack.phase}`);

  // 运行期心跳看门狗：防止 AI 生成的死循环脚本/超重动画把单个沙箱 iframe 长期打死。
  // 隐藏窗口/休眠期间不误杀；超时后仅熔断本卡片并卸载 iframe，主窗口与其他会话不受影响。
  useTimeoutAfter(
    watchdogActive && heartbeat.attempt === loadAttempt
      ? (heartbeat.phase === 'idle' ? WIDGET_HEARTBEAT_INTERVAL_MS : WIDGET_HEARTBEAT_TIMEOUT_MS)
      : null,
    () => {
      if (typeof document !== 'undefined' && document.hidden) {
        setHeartbeat(cur => ({ attempt: cur.attempt, seq: cur.seq + 1, phase: 'idle' }));
        return;
      }
      if (heartbeat.phase === 'idle') {
        const nextSeq = heartbeat.seq + 1;
        iframeRef.current?.contentWindow?.postMessage({ __ma: true, type: 'ping', seq: nextSeq }, '*');
        setHeartbeat({ attempt: loadAttempt, seq: nextSeq, phase: 'awaiting' });
        return;
      }
      errorRef.current = t('交互内容无响应（已自动熔断）');
      setError(errorRef.current);
      setLoadState('failed');
      statusRef.current = 'failed';
      widget.receipt('failed', visibleRef.current, errorRef.current);
    },
    `hb:${loadAttempt}:${heartbeat.phase}:${heartbeat.seq}`
  );

  if (match.mode === 'browser') {
    return (
      <div className="ma-ui-card is-browser" ref={cardRef}>
        <button
          type="button"
          className="ma-ui-linkcard"
          title={t('在网页区打开')}
          onClick={() => openInBrowserPane(url, owner)}
        >
          <span className="ma-ui-linkcard-glyph" aria-hidden="true">
            <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
              <path d="M3.5 3.5h9M3.5 8h9M3.5 12.5h5" />
            </svg>
          </span>
          <span className="ma-ui-linkcard-text">
            <span className="ma-ui-linkcard-title">{widget.title || children || file}</span>
          </span>
          <span className="ma-ui-linkcard-go" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M6 3.5h6.5V10M12.5 3.5L7 9M11 12.5H3.5V5" />
            </svg>
          </span>
        </button>
      </div>
    );
  }

  // inline：loading / alive 都直接挂 iframe（加载态由 iframe 背景骨架呈现）；
  // 未滚入视口（懒挂载）只留等高占位，不建 iframe——并发风暴与常驻浪费的根治
  return (
    <div className={`ma-ui-card is-inline${loadState === 'loading' ? ' is-loading' : ''}${loadState === 'failed' ? ' is-missing' : ''}${widget.collapsed ? ' is-collapsed' : ''}`} ref={cardRef}>
      <div className="ma-ui-toolbar chat-card-header">
        <span className="chat-card-header-icon" aria-hidden="true"><IconSliders size={18}/></span>
        {(widget.collapsed || sessionPage) && <span className="ma-ui-summary">{widget.title || children || t('交互内容')}</span>}
        <button type="button" className="ma-ui-collapse" aria-expanded={!widget.collapsed} aria-controls={contentId}
          onClick={widget.toggleCollapsed}>{t(widget.collapsed ? '展开' : '收起')}</button>
      </div>
      <div className={`acc${presence.stage === 'in' ? ' is-open' : ''}`} {...presence.spread}>
        <div className="acc-body" id={contentId} {...(widget.collapsed ? { inert: '' } : {})}
          style={{ visibility: !presence.mounted ? 'hidden' : undefined }}>
      {loadState === 'failed' ? (
        <div className="ma-ui-error">
          <span className="ma-ui-missing-text" role="status">{t('交互内容加载失败')}{error ? `：${t(error)}` : ''}</span>
          <div className="ma-ui-error-actions">
            <button type="button" onClick={() => {
              setError(''); errorRef.current = ''; setLoadState('loading'); statusRef.current = 'mounted';
              setLoadAttempt(attempt => attempt + 1);
            }}>{t('重试')}</button>
            <button type="button" onClick={() => openInBrowserPane(url, owner)}>{t('在网页区打开')}</button>
          </div>
        </div>
      ) : inView && widget.loaded ? (
        <iframe
          key={loadAttempt}
          ref={iframeRef}
          className="ma-ui-frame"
          style={{ height }}
          src={`${url}?attempt=${loadAttempt}`}
          title={file}
          sandbox="allow-scripts"
          onLoad={() => { widget.postAppearance(); widget.receipt(statusRef.current, visibleRef.current); }}
        />
      ) : (
        <div className="ma-ui-frame ma-ui-frame-holder" style={{ height }} aria-label={file} />
      )}
        </div>
      </div>
      {widget.warning && <div className="ma-ui-warning" role="status">{t('交互状态保存失败')}：{widget.warning}</div>}
    </div>
  );
}
