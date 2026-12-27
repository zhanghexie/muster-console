import { t } from '../../shared/i18n';
import { AccountNotice } from './notice';

export class AccountFailure extends AccountNotice {
  constructor(readonly code: string) { super(failureMessage(code)); }
}
function failureMessage(code: string): string {
  switch (code) {
    case 'credentials': return t('邮箱或密码不正确，请重新输入。');
    case 'password_required': return t('此账号已设置密码，请用邮箱和密码登录。');
    case 'registered': return t('该邮箱已有账号，请登录。旧版账号可先用验证码登录，再设置密码。');
    case 'legacy': return t('此邮箱没有可迁移的旧版账号，请用密码登录或注册。');
    case 'code': return t('验证码无效或已过期，请重新获取。');
    case 'session': return t('登录已过期或这台设备已被移除，请重新登录。');
    case 'mail': return t('验证码发送失败，请检查发信服务后重试。');
    case 'invitation': return t('账号服务正在试用中，暂未向此邮箱开放。');
    case 'changed': return t('同步版本已变化，请刷新并重新预览。');
    case 'rate': return t('请求过于频繁，请稍后再试。');
    case 'quota': return t('验证码发信额度已用完，请联系账号服务管理员。');
    case 'devices': return t('登录设备已达上限，请先在其他电脑移除旧设备。');
    case 'locked': return t('无法解锁同步数据，请刷新或重新登录。');
    case 'too_large': return t('同步内容太大，请减少模型数量。');
    case 'invalid': return t('账号请求无效，请检查邮箱、验证码和设备名称。');
    default: return t('暂时无法连接账号服务，请检查服务地址和网络。本机仍可使用。');
  }
}

/** A clean development sandbox never defaults to the production mail service. */
export function accountServiceOptions(packaged: boolean, sandbox: boolean, override?: string) {
  const allowDevelopment = !packaged && sandbox;
  return {
    origin: override?.trim() || (allowDevelopment ? undefined : 'https://signal.musterconsole.cn'),
    allowDevelopment
  };
}

export function accountOrigin(input: string, allowDevelopment = false): string {
  const url = URL.parse(input.trim());
  if (!url || url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      url.protocol !== 'https:' && !(allowDevelopment && url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new AccountNotice(t('请输入账号服务的 HTTPS 地址，仅包含域名和可选端口。'));
  }
  return url.origin;
}

export type Route = 'code' | 'login' | 'read' | 'write' | 'delete' | 'logout';
export async function post(origin: string, route: Route, data: object, session?: string, signal?: AbortSignal): Promise<unknown> {
  try {
    const timeout = AbortSignal.timeout(route === 'code' ? 30000 : 15000);
    const response = await fetch(origin + '/v1/' + route, {
      method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: 'Bearer ' + session } : {}) },
      body: JSON.stringify(data)
    });
    const reader = response.body?.getReader();
    if (!reader) throw new AccountFailure('offline');
    const parts: Buffer[] = [];
    let length = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      length += part.value.length;
      if (length > 1200000) { await reader.cancel(); throw new AccountFailure('too_large'); }
      parts.push(Buffer.from(part.value));
    }
    const value = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!response.ok) throw new AccountFailure(typeof value?.error === 'string' ? value.error : 'offline');
    return value;
  } catch (error) {
    if (error instanceof AccountFailure) throw error;
    throw new AccountFailure('offline');
  }
}
