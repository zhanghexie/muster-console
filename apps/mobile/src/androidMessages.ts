import { english } from './english';
import { getMobileLocale } from './i18n';

// Only called at our Android module boundaries. Native exceptions may include
// Expo’s bridge prefix. Leave unknown diagnostics and all host data untouched.
export function androidMessage(message: string): string {
  const detail = message.split('\n→ Caused by: ').at(-1) ?? '';
  if (!Object.prototype.hasOwnProperty.call(english, detail)) return message;
  const translation = english[detail as keyof typeof english];
  return getMobileLocale() === 'en' && typeof translation === 'string' ? translation : detail;
}
