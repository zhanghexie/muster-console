import * as SecureStore from 'expo-secure-store';
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { applyMobileLanguage, getMobileLocale, subscribeMobileLocale, t, type LanguageSetting } from '../i18n';

const LANGUAGE_KEY = 'muster.mobile.language.v1';

type LanguagePreference = {
  setting: LanguageSetting;
  saving: boolean;
  error?: string;
  select: (setting: LanguageSetting) => void;
};
const LanguageContext = createContext<LanguagePreference>({ setting: 'system', saving: false, select: () => {} });
export const useLanguagePreference = () => useContext(LanguageContext);
export const useMobileLocale = () => useSyncExternalStore(subscribeMobileLocale, getMobileLocale);

// One preference per phone. Native activity changes do not remount navigation,
// discard drafts, or change the locale of any paired desktop.
export function MobileLanguageProvider({ children }: { children: ReactNode }) {
  const [setting, setSetting] = useState<LanguageSetting>('system');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'read' | 'write'>();
  const current = useRef<LanguageSetting>('system');
  const pending = useRef(false);
  const mounted = useRef(false);
  const initialRead = useRef(Promise.resolve());

  function apply(next: LanguageSetting) {
    current.current = next;
    applyMobileLanguage(next);
    setSetting(next);
  }

  useEffect(() => {
    let active = true;
    mounted.current = true;
    initialRead.current = SecureStore.getItemAsync(LANGUAGE_KEY).then(value => {
      if (active) apply(value === 'zh-CN' || value === 'en' ? value : 'system');
    }).catch(() => {
      if (active) {
        apply('system');
        setError('read');
      }
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active' && current.current === 'system') applyMobileLanguage('system');
    });
    return () => {
      active = false;
      mounted.current = false;
      subscription.remove();
    };
  }, []);

  async function select(next: LanguageSetting) {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await initialRead.current;
      await SecureStore.setItemAsync(LANGUAGE_KEY, next);
      if (mounted.current) apply(next);
    } catch {
      if (mounted.current) setError('write');
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  const message = error === 'read' ? t('无法读取已保存的语言。') : error === 'write' ? t('语言未能保存，请重试。') : undefined;
  return <LanguageContext.Provider value={{ setting, saving, error: message, select }}>{children}</LanguageContext.Provider>;
}
