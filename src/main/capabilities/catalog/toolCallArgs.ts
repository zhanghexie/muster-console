import { errorMessage } from '../../../shared/errors';

/**
 * A7 工具参数双形态判定（注册面 execute 回调的纯函数）：
 * - 命名参数形态（真实 schema 注册后模型直传字段）：除 arguments_json 外任一键存在
 *   即视为它，此时忽略 arguments_json——pi 校验会放行未知键，防两形态混传时串味；
 * - arguments_json 字符串形态永久兼容（老会话历史/旧习惯不破）；
 * - 两者皆空 → 空参数对象。
 * 返回 discriminated union：arguments_json 非法 JSON 时 ok:false（注册面直接回
 * 错误内容，不走 executor）。args 允许非对象值（如裸数字/数组），executor 侧本就
 * 以 {value: …} 包装承接。
 */
export function resolveToolCallArgs(
  params: Record<string, unknown>
): { ok: true; args: unknown } | { ok: false; error: string } {
  const named: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (key !== 'arguments_json') named[key] = value;
  }
  if (Object.keys(named).length > 0) return { ok: true, args: named };
  const raw = params.arguments_json;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      return { ok: true, args: JSON.parse(raw) };
    } catch (e) {
      return { ok: false, error: `Invalid arguments JSON: ${errorMessage(e)}` };
    }
  }
  return { ok: true, args: {} };
}
