import { english } from './english';
import { systemLocale } from './systemLocale';

export type MobileLocale = 'zh-CN' | 'en';
export type LanguageSetting = MobileLocale | 'system';
type TranslationKey = keyof typeof english;
export type LabelKey = Exclude<TranslationKey, `${string}{{${string}`>;
type Slots<S extends string> = S extends `${string}{{${infer Key}}}${infer Tail}` ? Key | Slots<Tail> : never;
type Params<K extends TranslationKey> = [Slots<K>] extends [never] ? [] : [Record<Slots<K>, string | number>];

export function resolveMobileLocale(setting: LanguageSetting, system?: string): MobileLocale {
  if (setting !== 'system') return setting;
  const language = system ?? systemLocale();
  return !language || /^zh(?:[-_]|$)/i.test(language) ? 'zh-CN' : 'en';
}

let locale = resolveMobileLocale('system');
const listeners = new Set<() => void>();
export function getMobileLocale() { return locale; }
export function subscribeMobileLocale(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function applyMobileLanguage(setting: LanguageSetting) {
  const next = resolveMobileLocale(setting);
  if (next === locale) return;
  locale = next;
  for (const listener of listeners) listener();
}

// Only app-owned labels are keys. Values such as workspace names are inserted
// once, never interpreted as translations or as additional placeholders.
export function t<K extends TranslationKey>(key: K, ...args: Params<K>): string {
  const values: Record<string, string | number> | undefined = args[0];
  const translation = locale === 'en' ? english[key] : key;
  const text = typeof translation === 'string' ? translation : translation[values?.n === 1 ? 0 : 1];
  return values ? text.replace(/{{(\w+)}}/g, (_, name) => String(values[name])) : text;
}
