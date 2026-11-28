import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ChatMessage } from '../../../shared/types';
import { SPRING_TEXT, SPRING_TEXT_LONG, Spring } from './spring';
import { registerRevealTask } from './revealTicker';
import { REVEAL_HIDDEN_SNAP_CHARS, REVEAL_LONG_TEXT_CHARS, REVEAL_RENDER_MIN_INTERVAL, revealCharTotal } from './streamRevealModel';

/** Register one streaming text animation with the shared frame ticker. */
export function useStreamRevealTicker(message: ChatMessage, streaming: boolean, reduced: boolean, rootRef: RefObject<HTMLElement | null>): { id: string; n: number } | null {
  const [shown, setShown] = useState<{ id: string; n: number } | null>(null);
  const messageRef = useRef(message);
  messageRef.current = message;

  useEffect(() => {
    if (!streaming || reduced) return;
    const initial = revealCharTotal(messageRef.current);
    // 挂载即有正文（LRU 重挂/中途切回）：从当前全文起步，不回放旧内容
    const spring = new Spring(
      initial > REVEAL_LONG_TEXT_CHARS ? SPRING_TEXT_LONG : SPRING_TEXT,
      initial
    );
    let rendered = initial;
    if (initial > 0) setShown({ id: messageRef.current.id, n: initial });
    let visibleNow = true;
    let hiddenStreak = 0;
    let longTuning = initial > REVEAL_LONG_TEXT_CHARS;
    let lastRenderAt = 0;
    const unsub = registerRevealTask({
      measure: () => {
        const root = rootRef.current;
        // checkVisibility 覆盖 display:none 祖先与 content-visibility；checkVisibilityCSS
        // 连 xfade 的 visibility:hidden 保活层一起判隐；jsdom 等无实现环境视为可见
        type Checkable = Element & { checkVisibility?: (options?: { checkVisibilityCSS?: boolean }) => boolean };
        const check = (root as Checkable | null)?.checkVisibility;
        visibleNow =
          !document.hidden &&
          !!root &&
          root.isConnected &&
          (typeof check === 'function' ? check.call(root, { checkVisibilityCSS: true }) : true);
      },
      update: (dt, now) => {
        if (!visibleNow) {
          hiddenStreak++;
          return;
        }
        const wasHidden = hiddenStreak > 0;
        hiddenStreak = 0;
        const msg = messageRef.current;
        const t = revealCharTotal(msg);
        if (t <= rendered) {
          // 内容收缩（重生成/清空）：立即对齐，不倒放
          if (t < rendered) {
            spring.snap(t);
            rendered = t;
            setShown({ id: msg.id, n: t });
          }
          return;
        }
        // 隐藏期积压过长：吸附后继续，避免可见时播长追赶
        if (wasHidden && t - spring.pos > REVEAL_HIDDEN_SNAP_CHARS) spring.snap(t);
        if (!longTuning && t > REVEAL_LONG_TEXT_CHARS) {
          spring.setTuning(SPRING_TEXT_LONG);
          longTuning = true;
        }
        spring.target = t;
        spring.update(dt);
        const n = Math.max(0, Math.min(Math.round(spring.pos), t));
        if (n !== rendered && (n >= t || now - lastRenderAt >= REVEAL_RENDER_MIN_INTERVAL)) {
          lastRenderAt = now;
          rendered = n;
          setShown({ id: msg.id, n });
        }
      }
    });
    return unsub;
    // message.id：换消息（重挂/换代）重建引擎；正文增长不重跑（target 经 ref 每帧读）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.id, streaming, reduced]);

  return shown;
}
