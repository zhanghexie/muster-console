import React from 'react';
import { useTranslation } from 'react-i18next';
import { useOverlayDismiss } from '../keybindings/KeybindingHost';

export interface BoardSessionRenameInputProps {
  value: string;
  inputRef?: React.Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  inCanvas?: boolean;
}

function stopPropagation(event: React.SyntheticEvent): void {
  event.stopPropagation();
}

export function BoardSessionRenameInput({
  value,
  inputRef,
  onChange,
  onCommit,
  onCancel,
  inCanvas = false
}: BoardSessionRenameInputProps): React.JSX.Element {
  const { t } = useTranslation();
  // 全局快捷键先于输入框捕获 Escape，画布编辑需要排在看板之上。
  useOverlayDismiss(inCanvas, onCancel);
  return (
    <input
      ref={inputRef}
      className="session-rename-input"
      aria-label={t('重命名')}
      value={value}
      autoFocus
      onChange={(event) => onChange(event.target.value)}
      onPointerDown={inCanvas ? stopPropagation : undefined}
      onClick={stopPropagation}
      onDoubleClick={inCanvas ? stopPropagation : undefined}
      onBlur={() => onCommit()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          onCommit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          onCancel();
        }
      }}
    />
  );
}
