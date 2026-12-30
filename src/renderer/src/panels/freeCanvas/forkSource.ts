/**
 * 旧版 GUI Fork 逐条复制到分叉点（含），保留原消息 ID。两边随后各自追加，
 * 所以相同位置 ID 一致的最后一条就是截点。只在点旧边时查，单次只取一条。
 */
export async function legacyForkMessageId(
  sourceId: string, childId: string, current: () => boolean
): Promise<string | undefined> {
  const read = (id: string, end?: number) => window.api.agentSession.historyRange(id, end, 1);
  const [source, child] = await Promise.all([read(sourceId), read(childId)]);
  if (!source?.total || !child?.total || !current()) return;
  let low = 0;
  let high = Math.min(source.total, child.total);
  let match: string | undefined;
  // 一端仍停在截点时，只需和另一端同位置的消息比较一次。
  let end = high;
  while (low < high && current()) {
    const [a, b] = await Promise.all([
      end === source.total ? source : read(sourceId, end),
      end === child.total ? child : read(childId, end)
    ]);
    if (a?.before !== end - 1 || b?.before !== end - 1 || !a.messages[0] || !b.messages[0]) return;
    if (a.messages[0].id === b.messages[0].id) {
      low = end;
      match = a.messages[0].id;
    } else {
      high = end - 1;
    }
    end = Math.ceil((low + high) / 2);
  }
  return match;
}
