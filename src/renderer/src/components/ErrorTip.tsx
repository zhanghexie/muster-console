import React from 'react';
import { useTranslation } from 'react-i18next';
import { showTip, useErrorTipSource } from '../tips';

/** Publish a committed error state without occupying space in its source view. */
export function ErrorTip({ message, active = true }: { message?: string | null; active?: boolean }): null {
  useErrorTipSource(message, active);
  return null;
}

/** Historical failures stay available on demand without replaying on mount. */
export function ErrorTipDetails({ message }: { message: string }): React.JSX.Element {
  const { t } = useTranslation();
  return <button type="button" className="ui-btn tiny" onClick={() => showTip(message, { tone: 'error' })}>
    {t('查看详情')}
  </button>;
}
