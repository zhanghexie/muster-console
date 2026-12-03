import React from 'react';
import { useTranslation } from 'react-i18next';
import { formatRelativeTime } from '../../../../shared/relativeTime';
import { thinkingLevelLabel } from './composerHelpers';

const CTX_RING_C = 2 * Math.PI * 6.5;

interface Props {
  usage: { frac: number | null; label: string };
  staleAt?: number;
  thinkingLevel?: string | null;
}

export function ComposerContextUsage({ usage, staleAt, thinkingLevel }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { frac, label } = usage;
  const name = t('上下文用量');
  const thinking = thinkingLevel === undefined ? ''
    : `${t('思考强度')} · ${thinkingLevel === null ? t('跟随默认') : thinkingLevelLabel(thinkingLevel)}`;
  const details = [label, thinking, staleAt ? t('最后更新 {{time}}', { time: formatRelativeTime(staleAt) }) : ''].filter(Boolean);
  return (
    <span className={`agent-ctx-ring${frac !== null ? ' has-usage' : ''}`} role="img" tabIndex={0}
      title={[name, ...details].join('\n')} aria-label={name} aria-description={details.join(' · ') || undefined}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle className="agent-ctx-ring-track" cx="8" cy="8" r="6.5" strokeWidth="2" />
        {frac !== null ? (
          <circle
            className={`agent-ctx-ring-val${frac >= 0.9 ? ' is-high' : frac >= 0.75 ? ' is-warn' : ''}`}
            cx="8" cy="8" r="6.5" strokeWidth="2" strokeLinecap="round"
            strokeDasharray={CTX_RING_C}
            strokeDashoffset={CTX_RING_C * (1 - Math.min(1, frac))}
            transform="rotate(-90 8 8)"
          />
        ) : null}
      </svg>
    </span>
  );
}
