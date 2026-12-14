import { androidMessage } from '../androidMessages';
import { english } from '../english';
import { applyMobileLanguage, getMobileLocale, resolveMobileLocale, t } from '../i18n';
import { formatConversationTime } from '../ui/Home';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);

afterEach(() => applyMobileLanguage('zh-CN'));

test('system language and explicit overrides follow the desktop language policy', () => {
  for (const locale of ['zh', 'zh-CN', 'zh-Hant-TW', 'ZH_hans', '']) expect(resolveMobileLocale('system', locale)).toBe('zh-CN');
  for (const locale of ['en-US', 'fr', 'de-DE']) expect(resolveMobileLocale('system', locale)).toBe('en');
  expect(resolveMobileLocale('zh-CN', 'en-GB')).toBe('zh-CN');
  expect(resolveMobileLocale('en', 'zh-Hans')).toBe('en');
  applyMobileLanguage('en');
  expect(getMobileLocale()).toBe('en');
  expect(t('{{n}} 个会话', { n: 0 })).toBe('0 sessions');
  expect(t('{{n}} 个会话', { n: 1 })).toBe('1 session');
  expect(t('来自 {{name}}', { name: '设置 {{name}} $&' })).toBe('From 设置 {{name}} $&');
});

test('catalog translations contain no Chinese strings and retain the source placeholders', () => {
  const params = (text: string) => text.match(/{{\w+}}/g)?.sort() ?? [];
  for (const [key, translated] of Object.entries(english)) {
    for (const text of typeof translated === 'string' ? [translated] : translated) {
      expect(text.trim()).not.toBe('');
      expect(text).not.toMatch(/\p{Script=Han}/u);
      expect(params(text)).toEqual(params(key));
    }
  }
});

test('local conversation dates use the selected language', () => {
  const now = new Date(2026, 11, 13, 15);
  const yesterday = new Date(2026, 11, 12).getTime();
  const older = new Date(2026, 11, 5).getTime();
  expect(formatConversationTime(yesterday, now)).toBe('昨天');
  expect(formatConversationTime(older, now)).toBe('12月5日');
  applyMobileLanguage('en');
  expect(formatConversationTime(yesterday, now)).toBe('Yesterday');
  expect(formatConversationTime(older, now)).toBe('Dec 5');
  expect(formatConversationTime(new Date(2025, 1, 3).getTime(), now)).toBe('Feb 3, 2025');
});

test('Android bridge text only translates app errors and does not rewrite another service’s text', () => {
  applyMobileLanguage('en');
  expect(androidMessage('Remote error\n→ Caused by: 正在停止后台连接，请稍后重试。'))
    .toBe('Stopping the background connection. Try again later.');
  expect(androidMessage('远程自定义错误：工作区')).toBe('远程自定义错误：工作区');
});
