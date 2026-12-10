import { renderHook } from '@testing-library/react-native';
import { toneColors } from '../Primitives';
import { frostedMaterial, useMobileTheme } from '../theme';

let mockColorScheme: 'light' | 'dark';
jest.mock('@expo/vector-icons/Ionicons', () => () => null);
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => mockColorScheme,
}));

function luminance(gray: string): number {
  const value = Number.parseInt(gray.slice(1, 3), 16) / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

test.each(['light', 'dark'] as const)('keeps %s app colors neutral and primary text readable', scheme => {
  mockColorScheme = scheme;
  const { result } = renderHook(useMobileTheme);
  const { colors, darkMode } = result.current;
  expect(darkMode).toBe(scheme === 'dark');
  for (const color of Object.values(colors)) expect(color).toMatch(/^#([\da-f]{2})\1\1$/i);

  const textPairs = [
    { text: colors.text, fill: colors.page },
    { text: colors.muted, fill: colors.surface },
    { text: colors.onAction, fill: colors.action },
    ...(['plain', 'active', 'attention'] as const).map(tone => toneColors(colors, tone)),
  ];
  for (const { text, fill } of textPairs) {
    const [dark, light] = [luminance(text), luminance(fill)].sort((a, b) => a - b);
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
});

test.each(['light', 'dark'] as const)('keeps %s glass controls readable over high-contrast content', scheme => {
  mockColorScheme = scheme;
  const { result } = renderHook(useMobileTheme);
  const { colors } = result.current;
  const farthestBackground = scheme === 'dark' ? 255 : 0;
  const background = frostedMaterial(colors);
  for (const fill of [background.fill, background.fallback, background.navigation]) {
    const [r, g, b, alpha] = fill.slice(5, -1).split(',').map(Number);
    expect(r).toBe(g);
    expect(g).toBe(b);
    expect(alpha).toBeLessThan(1);
    const composite = Math.round(r * alpha + farthestBackground * (1 - alpha));
    const [dark, light] = [luminance(colors.secondary), luminance(`#${composite.toString(16).padStart(2, '0')}`)].sort((a, b) => a - b);
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(4.5);
  }
  const navigationAlpha = Number(background.navigation.slice(5, -1).split(',')[3]);
  expect(Math.ceil(255 * (1 - navigationAlpha))).toBeLessThanOrEqual(8);
});
