import { RESULT_MAX_CHARS } from '../../shared/toolResultBudget';
import type { VersionedDelivery } from '../../shared/workerDelivery';
import { deliveryDigest } from '../agent/orchestrator/deliveryOrigin';

type Detail = Record<string, unknown>;

/** Preserve complete requirements, checks and repository identities across the host tool result limit.
 * Pages are stateless. A changed delivery, candidate, scope or expired preview invalidates the cursor. */
export function deliveryPage(id: string, current: VersionedDelivery, detail: Detail, cursor?: string) {
  const preview = detail.deliveryPreview as Detail | undefined;
  const { deliveryRef, round, review, requirementsRef } = current;
  const header = { sessionId: id, delivery: { deliveryRef, round, review, requirementsRef },
    deliveryPreview: preview && { ok: preview.ok, block: preview.block, canPass: preview.canPass,
      canVerify: preview.canVerify, canIntegrate: preview.canIntegrate, error: preview.error },
    sessionDetailsOmitted: 'For the session alone use deliveryCursor="session". Follow nextDeliveryCursor before deciding.' };
  const items: { field: string; index?: number; value: unknown }[] = [];
  const add = (field: string, value: unknown, index?: number) => {
    if (value !== undefined) items.push({ field, index, value });
  };
  const fields = (prefix: string, value: Detail, skip: readonly string[] = []) => {
    for (const [name, item] of Object.entries(value)) {
      if (skip.includes(name) || item === undefined) continue;
      const field = prefix + '.' + name;
      if (Array.isArray(item)) item.forEach((v, index) => add(field, v, index));
      else if (name === 'operation' && item) fields(field, item as Detail);
      else add(field, item);
    }
  };
  fields('delivery', detail.delivery as Detail, ['round', 'deliveryRef', 'review', 'requirementsRef',
    ...(preview?.candidate ? ['candidate'] : [])]);
  if (detail.requirements) fields('requirements', detail.requirements as Detail);
  add('requirementsError', detail.requirementsError);
  if (preview) {
    // criteria and checks already occur in requirements and delivery.
    for (const field of ['candidate', 'evidence']) if (Array.isArray(preview[field]))
      preview[field].forEach((value, i) => add('deliveryPreview.' + field, value, i));
  }
  if (detail.lastDecision) fields('lastDecision', detail.lastDecision as Detail);
  const token = deliveryDigest([header, preview?.previewRef, items]);
  const start = cursor ? Number(cursor.split('.')[0]) : 0;
  if (cursor && (cursor !== start + '.' + token || !Number.isSafeInteger(start) || start <= 0 || start >= items.length))
    throw new Error('stale_delivery: restart the delivery preview.');
  // Leave room for the tool envelope, next cursor and the final merge preview reference.
  const budget = RESULT_MAX_CHARS - 640 - JSON.stringify(header).length;
  let size = 0, end = start;
  while (end < items.length) {
    const chars = JSON.stringify(items[end]).length + 1;
    if (size + chars > budget) break;
    size += chars;
    end++;
  }
  if (end === start && items.length) throw new Error('delivery_item_too_large: inspect this Worker in the desktop.');
  return { ...header, deliveryItems: items.slice(start, end),
    nextDeliveryCursor: end < items.length ? end + '.' + token : null,
    ...(end === items.length && preview?.previewRef ?
      { deliveryPreview: { ...header.deliveryPreview, previewRef: preview.previewRef } } : {}) };
}
