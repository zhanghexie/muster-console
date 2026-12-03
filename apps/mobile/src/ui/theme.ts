import { Platform, StyleSheet, useColorScheme } from 'react-native';

const light = {
  surface: '#F6F6F6',
  page: '#FFFFFF',
  raised: '#F0F0F0',
  pressed: '#E3E3E3',
  line: '#DFDFDF',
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
  page: '#1C1C1C',
  raised: '#282828',
  pressed: '#373737',
  line: '#3E3E3E',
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

export function useMobileTheme(): { colors: MobileColors; darkMode: boolean } {
  const darkMode = useColorScheme() === 'dark';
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
});
