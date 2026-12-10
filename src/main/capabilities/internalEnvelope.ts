/**
 * 内部信封字段的唯一真源：宿主在模型参数之外注入的身份/归属字段。
 *
 * 这些字段是宿主与工具之间的私有约定，模型可伪造，所以任何入口都必须在**校验与执行之前**
 * 剥掉它们，再把可信身份按 shared/hostTools meta 的 bind 重新注入。直连工具
 * （workerBinding）、run 入口（runFactory.resolveRunToolCall）与投影路由
 * （projectedHostRoute）共用本清单：禁止在调用方另写一份 delete 列表，否则新增信封字段
 * 时会出现「直连剥了、run 入口撞 additionalProperties:false」这类分裂行为。
 */
import { ACTOR_SESSION_ID_ARG } from './hosts/actors';

/** 内部信封字段清单（新增字段先登记在这里，再更新本文件所有消费方的测试）。 */
export const INTERNAL_ENVELOPE_FIELDS = [ACTOR_SESSION_ID_ARG, '__browserOwner'] as const;

/** 浅拷贝后剥掉全部内部信封字段；其余参数原样保留。 */
export function stripInternalEnvelope(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const field of INTERNAL_ENVELOPE_FIELDS) delete out[field];
  return out;
}
