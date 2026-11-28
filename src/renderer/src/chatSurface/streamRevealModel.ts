import type { ChatMessage } from '../../../shared/types';

/** 正文超过该长度换「长文」弹簧参数（k=144/c=24，稍缓） */
export const REVEAL_LONG_TEXT_CHARS = 4000;
/** 揭示渲染节拍下限（ms）：markdown 重解析限 ≤30 次/秒（节拍下限，非动画时长 token） */
export const REVEAL_RENDER_MIN_INTERVAL = 33;
/** 面板隐藏期间积压超过该字符数：重新可见时直接吸附，不播长追赶动画 */
export const REVEAL_HIDDEN_SNAP_CHARS = 600;

/** 消息的正文总字符数（parts 正文段累计；无 parts 退 content）。工具/思考不计入。 */
export function revealCharTotal(message: ChatMessage): number {
  if (message.parts?.length) {
    let total = 0;
    for (const p of message.parts) {
      if (p?.kind === 'text') total += p.text.length;
    }
    return total;
  }
  return message.content?.length ?? 0;
}
