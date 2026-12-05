const mockPlatform = { OS: 'android' };
const mockReadModule = jest.fn();
const mockRequireView = jest.fn();
const mockNativeView = jest.fn(() => null);

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) => mockReadModule(name),
  requireNativeView: (name: string) => mockRequireView(name),
}));
jest.mock('react-native', () => ({
  Platform: mockPlatform,
  StyleSheet: { create: (styles: unknown) => styles },
}));

function loadWindowStyle() {
  let component!: typeof import('../androidWindowStyle').AndroidWindowStyle;
  jest.isolateModules(() => { component = require('../androidWindowStyle').AndroidWindowStyle; });
  return component;
}

beforeEach(() => {
  mockPlatform.OS = 'android';
  mockReadModule.mockReset().mockReturnValue({});
  mockRequireView.mockReset().mockReturnValue(mockNativeView);
});

test('keeps the same window view and updates its appearance when the theme changes', () => {
  const WindowStyle = loadWindowStyle();
  const light = WindowStyle({ dark: false });
  const dark = WindowStyle({ dark: true });
  expect(mockReadModule).toHaveBeenCalledWith('MusterAndroidWindowStyle');
  expect(mockRequireView).toHaveBeenCalledTimes(1);
  expect(mockRequireView).toHaveBeenCalledWith('MusterAndroidWindowStyle');
  expect(light?.type).toBe(mockNativeView);
  expect(dark?.type).toBe(light?.type);
  expect(light?.props.dark).toBe(false);
  expect(dark?.props).toMatchObject({
    dark: true, pointerEvents: 'none', collapsable: false,
    importantForAccessibility: 'no-hide-descendants', style: { width: 0, height: 0 },
  });
});

test('renders nothing for Android builds without the native view', () => {
  mockReadModule.mockReturnValue(null);
  expect(loadWindowStyle()({ dark: true })).toBeNull();
  expect(mockRequireView).not.toHaveBeenCalled();
});

test('keeps iOS on its existing status-bar integration', () => {
  mockPlatform.OS = 'ios';
  expect(loadWindowStyle()({ dark: true })).toBeNull();
  expect(mockReadModule).not.toHaveBeenCalled();
  expect(mockRequireView).not.toHaveBeenCalled();
});
