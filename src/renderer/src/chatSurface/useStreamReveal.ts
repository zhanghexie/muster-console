/**
 * 流式揭示引擎（2026-10-30）：把「数据到达节奏」与「上屏节奏」解耦。
 *
 * 模型：一条流式 assistant 消息的全局字符预算 shown（累计正文长度），由二阶
 * 阻尼弹簧（spring.ts）逐帧推进；工具/思考段不占预算：
 * - 正文段按到达顺序累计 startOffset，渲染 local = clamp(shown - startOffset,
 *   0, len) 的前缀——只有变化的段才拿到新 text（引用稳定，ChatMarkdownBody
 *   memo 只重解析活动段）；
 * - 工具段在「它之前的正文已全部揭示」（shown >= startOffset）时整行一次性
 *   插入（parts 前缀截断天然幂等：React 按原 part 下标 keyed upsert，不重复）；
 * - 思考段是 live 活动指示（ThinkingIndicator 单行），不排队、即时出现。
 *
 * 数据侧只累加全文（store/deltaBatcher 不变）；本 Hook 在 ChatMessageView 行内
 * 自持状态逐帧重渲，绕过转写层的行缓存（B1-6 元素缓存不动，未变行零成本）。
 * 推进挂在全局唯一 rAF ticker（revealTicker.ts）；流结束（streaming 翻 false）、
 * 切会话/重新生成（行按消息 id 重挂）即对齐最终状态、注销任务、无残余动画。
 * 用户或系统「减少动态」时揭示关闭：文本按合批节奏直出（现状行为）。
 */
import React, { useSyncExternalStore } from 'react';
import type { ChatDisplayPart, ChatMessage } from '../../../shared/types';
import {
  prefersReducedMotionPreference,
  subscribeInteractionPreferences
} from '../interactionPreferences';
import { revealCharTotal } from './streamRevealModel';
import { useStreamRevealTicker } from './useStreamRevealTicker';

export { REVEAL_HIDDEN_SNAP_CHARS, REVEAL_LONG_TEXT_CHARS, REVEAL_RENDER_MIN_INTERVAL, revealCharTotal } from './streamRevealModel';

/**
 * 按字符预算截断 parts 视图（纯函数）：
 * - 正文段显示前缀 local = clamp(floor(shown)-累计, 0, len)，全显示的段保留原引用；
 * - 工具段当且仅当 shown >= 它之前的正文累计（startOffset）时保留——不满足即被
 *   截掉，后续正文按同一预算自然为空，顺序恒与数据到达一致；
 * - 思考段原样保留（live 指示不排队）。
 * 返回 null 表示无需截断（全部可见），调用方直接复用原消息引用。
 */
export function applyRevealToParts(
  parts: readonly ChatDisplayPart[],
  shown: number
): ChatDisplayPart[] | null {
  if (parts.length === 0) return null;
  const budget = Math.floor(shown);
  let cumulative = 0;
  let out: ChatDisplayPart[] | null = null;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) {
      if (out) out.push(p);
      continue;
    }
    if (p.kind === 'text') {
      if (p.text.length === 0) {
        if (out) out.push(p);
        continue;
      }
      const take = Math.max(0, Math.min(p.text.length, budget - cumulative));
      if (take === p.text.length) {
        if (out) out.push(p);
      } else {
        out ??= parts.slice(0, i);
        if (take > 0) out.push({ kind: 'text', text: p.text.slice(0, take) });
      }
      cumulative += p.text.length;
    } else if (p.kind === 'tool') {
      if (budget >= cumulative) {
        if (out) out.push(p);
      } else {
        out ??= parts.slice(0, i);
      }
    } else if (out) {
      out.push(p);
    }
  }
  return out;
}

/**
 * 流式消息的揭示投影：返回按当前字符预算截断后的消息视图（或原消息引用）。
 * 只应作用于「正在流式」的 assistant 行；非流式/减少动态/预算已满时原样返回。
 */
export function useStreamReveal(
  message: ChatMessage,
  streaming: boolean,
  rootRef: React.RefObject<HTMLElement | null>
): ChatMessage {
  const reduced = useSyncExternalStore(
    subscribeInteractionPreferences,
    prefersReducedMotionPreference
  );
  const shown = useStreamRevealTicker(message, streaming, reduced, rootRef);

  const total = revealCharTotal(message);
  if (!streaming || reduced || total === 0 || !shown || shown.id !== message.id || shown.n >= total) {
    return message;
  }
  if (message.parts?.length) {
    const parts = applyRevealToParts(message.parts, shown.n);
    return parts ? { ...message, parts } : message;
  }
  return { ...message, content: message.content.slice(0, shown.n) };
}
