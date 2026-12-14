// Hermes provides the device locale on both Android and iOS. Resolve it again
// on foreground, as Android can change language while the app is suspended.
export function systemLocale(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().locale; }
  catch { return 'zh-CN'; }
}
