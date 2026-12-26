import React from 'react';
import { useTranslation } from 'react-i18next';

/* ---------- 顶栏（L1/L2 共用骨架；L3 自带状态胶囊自绘） ---------- */

export function MobileTopbar(props: {
  title: string;
  onBack?: () => void;
  backLabel?: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <header className="ma-topbar">
      {props.onBack ? (
        <button
          type="button"
          className="ma-topbar-btn"
          aria-label={props.backLabel ?? t('返回')}
          onClick={props.onBack}
        >
          <span className="ma-icon-back" aria-hidden />
        </button>
      ) : (
        <span className="ma-topbar-spacer" aria-hidden />
      )}
      <div className="ma-topbar-title">
        <span className="ma-topbar-name">{props.title}</span>
      </div>
      {props.children}
    </header>
  );
}
