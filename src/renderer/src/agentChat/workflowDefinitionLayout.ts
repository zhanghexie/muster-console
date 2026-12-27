import type { WorkflowDefinitionTopology } from '../../../shared/workflow';

type Item = { node: WorkflowDefinitionTopology['nodes'][number]; x: number; y: number };
type Size = { width: number; height: number };
export type Direction = 'horizontal' | 'vertical';

// Ranks come from graphLayout. Repack this page only, keeping source order within each rank.
export function definitionLayout(items: Item[], edges: WorkflowDefinitionTopology['edges'], size: Size | null, direction?: Direction) {
  const ranks = new Map<number, Item[]>();
  for (const item of items) {
    if (!ranks.has(item.x)) ranks.set(item.x, []);
    ranks.get(item.x)!.push(item);
  }
  const layers = [...ranks.keys()].sort((a, b) => a - b).map(key => ranks.get(key)!);
  const breadth = Math.max(1, ...layers.map(layer => layer.length));
  const depth = Math.max(1, layers.length);
  const w = size?.width || 960, h = size?.height || 640;
  const horizontalFit = Math.min(w / (depth * 178), h / (breadth * 114));
  const verticalFit = Math.min(w / (breadth * 206), h / (depth * 90));
  const vertical = direction ? direction === 'vertical' : horizontalFit < 1 && verticalFit > horizontalFit;
  const freeHeight = h - 48 - 24;
  const compact = vertical && (w < breadth * 176 || freeHeight < depth * 62 + (depth - 1) * 27);
  const crossGap = vertical ? (compact ? 14 : 32) : 50;
  const nodeWidth = vertical
    ? Math.max(110, Math.min(184, Math.floor((w - 28 + crossGap) / breadth) - crossGap))
    : 138;
  const nodeHeight = vertical ? (compact ? 46 : 62) : 72;
  const length = vertical ? nodeHeight : nodeWidth;
  const breadthStep = (vertical ? nodeWidth : nodeHeight) + crossGap;
  const availableGap = Math.floor((freeHeight - depth * nodeHeight) / Math.max(1, depth - 1));
  const gap = vertical ? Math.max(26, Math.min(44, availableGap)) : 44;
  const step = length + gap;
  const placed = new Map<string, { along: number; across: number }>();
  const parents = new Map<string, string[]>();
  for (const edge of edges) {
    if (!parents.has(edge.to)) parents.set(edge.to, []);
    parents.get(edge.to)!.push(edge.from);
  }
  layers.forEach((layer, rank) => layer.forEach(({ node }, index) => {
    const sources = parents.get(node.id);
    const parent = sources?.length === 1 ? placed.get(sources[0]) : undefined;
    // A single continuation stays in its lane until it actually joins another branch.
    const lane = layer.length === 1 && parent ? parent.across : (breadth - layer.length) * breadthStep / 2 + index * breadthStep;
    placed.set(node.id, { along: rank * step, across: lane });
  }));
  const point = (along: number, across: number) => vertical ? { x: across, y: along } : { x: along, y: across };
  const layout = items.map(({ node }) => {
    const position = placed.get(node.id)!;
    return { node, ...point(position.along + 12, position.across + 12) };
  });
  const positions = new Map(layout.map(item => [item.node.id, item]));
  const bounds = point((depth - 1) * step + length + 24, breadth * breadthStep - crossGap + 24);
  const crossSize = breadthStep - crossGap;
  const pair = (u: number, v: number) => {
    const { x, y } = point(u, v);
    return `${x} ${y}`;
  };
  const paths = edges.flatMap((edge, index) => {
    const a = placed.get(edge.from), b = placed.get(edge.to);
    if (!a || !b) return [];
    const from = a.along + 12 + length, to = b.along + 12;
    const offset = Math.sign(b.across - a.across) * Math.round(crossSize / 4);
    const start = a.across + 12 + crossSize / 2 + offset;
    const end = b.across + 12 + crossSize / 2 - offset;
    const bend = (u: number, v: number, dest: number, target: number) => {
      const mid = (u + dest) / 2;
      return `C ${pair(mid, v)}, ${pair(mid, target)}, ${pair(dest, target)}`;
    };
    let d = `M ${pair(from, start)} `;
    const last = to - gap;
    let lane = start;
    if (last > from) {
      // Route a long dependency through a free lane, never behind an intervening node.
      const obstacles = [...placed.values()].filter(p => p.along > a.along && p.along < b.along);
      if (obstacles.some(p => start >= p.across + 8 && start <= p.across + crossSize + 16)) {
        lane = start < bounds[vertical ? 'x' : 'y'] / 2 ? 6 : bounds[vertical ? 'x' : 'y'] - 6;
        d += bend(from, start, from + gap, lane);
      }
      d += ` L ${pair(last, lane)} `;
    }
    d += bend(last, lane, to, end);
    const label = point(last + gap / 2, (lane + end) / 2);
    return [{ edge, index, d, mid: label.x, labelY: label.y + (vertical ? 4 : -7) }];
  });
  return { layout, positions, paths, width: bounds.x, height: bounds.y, nodeWidth, nodeHeight, vertical, compact };
}
