import { useTimeoutAfter } from '../hooks/useTimeoutAfter';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchBar } from '../components/SearchBar';

/** 仓库搜索框输入防抖：父级 displayedRepos 重算不随每击键 */
export const SEARCH_QUERY_DEBOUNCE_MS = 150;

/** 仓库搜索框：本地受控 + 150ms 防抖上抛，击键不触发父级树过滤重算 */
export function GitRepoSearchInput({
  inputRef,
  onQueryChange,
  onClose,
  matchCount,
  matchTotal
}: {
  inputRef: { current: HTMLInputElement | null };
  onQueryChange: (q: string) => void;
  onClose: () => void;
  matchCount?: number;
  matchTotal?: number;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const attachInput = useCallback((input: HTMLInputElement | null) => {
    inputRef.current = input;
    input?.focus();
  }, [inputRef]);
  const queryIdentity = useMemo(() => ({ value, onQueryChange }), [value, onQueryChange]);
  useTimeoutAfter(SEARCH_QUERY_DEBOUNCE_MS, () => onQueryChange(value), queryIdentity);
  return (
    <SearchBar
      ref={attachInput}
      placeholder={t('搜索仓库…')}
      aria-label={t('搜索仓库…')}
      value={value}
      onChange={setValue}
      matchCount={value.trim() ? matchCount : undefined}
      matchTotal={value.trim() ? matchTotal : undefined}
      onEscape={() => {
        setValue('');
        onQueryChange('');
        onClose();
      }}
      onBlur={() => {
        if (!value.trim()) onClose();
      }}
    />
  );
}
