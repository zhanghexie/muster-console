import * as SecureStore from 'expo-secure-store';
import { createContext, createElement, type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Appearance, Platform, StyleSheet, useColorScheme } from 'react-native';
import type { LabelKey } from '../i18n';

export type MobileAppearance = 'system' | 'light' | 'dark';

type AppearancePreference = {
  mode: MobileAppearance;
  saving: boolean;
  error?: LabelKey;
  select: (mode: MobileAppearance) => void;
};

const APPEARANCE_KEY = 'muster.mobile.appearance.v1';
const AppearancePreference = createContext<AppearancePreference>({ mode: 'system', saving: false, select: () => {} });

function applyNativeAppearance(mode: MobileAppearance) {
  // Keep native dialogs, input controls and system-owned styles in sync with
  // the app. Unspecified removes the override and restores system changes.
  Appearance.setColorScheme(mode === 'system' ? 'unspecified' : mode);
}

export function MobileThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setMode] = useState<MobileAppearance>('system');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<LabelKey>();
  const mounted = useRef(false);
  const pending = useRef(false);
  const initialRead = useRef(Promise.resolve());

  useEffect(() => {
    mounted.current = true;
    let active = true;
    initialRead.current = SecureStore.getItemAsync(APPEARANCE_KEY).then(stored => {
      if (!active || (stored !== 'light' && stored !== 'dark')) return;
      applyNativeAppearance(stored);
      setMode(stored);
    }).catch(() => { if (active) setError('无法读取已保存的外观。'); });
    return () => { active = false; mounted.current = false; };
  }, []);

  async function update(next: MobileAppearance) {
    if (pending.current || next === mode) return;
    pending.current = true;
    setError(undefined);
    setSaving(true);
    try {
      await initialRead.current;
      await SecureStore.setItemAsync(APPEARANCE_KEY, next);
      if (mounted.current) {
        applyNativeAppearance(next);
        setMode(next);
      }
    } catch {
      if (mounted.current) setError('外观未能保存，请重试。');
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return createElement(AppearancePreference.Provider, { value: { mode, saving, error, select: next => { void update(next); } } }, children);
}

export function useMobileAppearance() {
  return useContext(AppearancePreference);
}

const light = {
  surface: '#F6F6F6',
  page: '#FFFFFF',
  raised: '#EEEEEE',
  pressed: '#E3E3E3',
  line: '#D8D8D8',
  text: '#171717',
  secondary: '#454545',
  muted: '#626262',
  disabled: '#6C6C6C',
  tint: '#EAEAEA',
  accent: '#202020',
  action: '#171717',
  onAction: '#FFFFFF',
  selection: '#D0D0D0',
};

const dark: typeof light = {
  surface: '#141414',
  page: '#202020',
  raised: '#2B2B2B',
  pressed: '#373737',
  line: '#474747',
  text: '#F5F5F5',
  secondary: '#D4D4D4',
  muted: '#B0B0B0',
  disabled: '#A1A1A1',
  tint: '#303030',
  accent: '#F0F0F0',
  action: '#F3F3F3',
  onAction: '#171717',
  selection: '#555555',
};

export type MobileColors = typeof light;

const frosted = {
  light: { tint: 'systemUltraThinMaterialLight', fill: 'rgba(255,255,255,0.74)', fallback: 'rgba(255,255,255,0.95)', navigation: 'rgba(255,255,255,0.97)' },
  dark: { tint: 'systemUltraThinMaterialDark', fill: 'rgba(32,32,32,0.82)', fallback: 'rgba(32,32,32,0.96)', navigation: 'rgba(32,32,32,0.97)' },
} as const;

export function frostedMaterial(colors: MobileColors) {
  return colors.surface === dark.surface ? frosted.dark : frosted.light;
}

export function useMobileTheme(): { colors: MobileColors; darkMode: boolean } {
  const { mode } = useMobileAppearance();
  const systemMode = useColorScheme();
  const darkMode = mode === 'system' ? systemMode === 'dark' : mode === 'dark';
  return { colors: darkMode ? dark : light, darkMode };
}

export function inputColors(colors: MobileColors) {
  // iOS uses the selection tint for the caret. Android exposes each separately.
  return { selectionColor: Platform.OS === 'ios' ? colors.accent : colors.selection, cursorColor: colors.accent };
}

export const layout = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  screen: { width: '100%', maxWidth: 610, alignSelf: 'center', flex: 1 },
  screenPadding: { paddingHorizontal: 20 },
  hairline: { borderWidth: StyleSheet.hairlineWidth },
  navigation: { shadowColor: '#000000', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.09, shadowRadius: 4, elevation: 1 },
  floating: { shadowColor: '#000000', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.12, shadowRadius: 8, elevation: 3 },
});
