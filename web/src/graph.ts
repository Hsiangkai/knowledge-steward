export interface GraphNode {
  id: string;
  name: string;
  category: string;
  links: number;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/** The subgraph within `depth` links of `id` (including it), keeping only edges between kept nodes. */
export function neighborhood(g: GraphData, id: string, depth: number): GraphData {
  const keep = new Set([id]);
  let frontier = [id];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const e of g.edges) {
      for (const [from, to] of [
        [e.source, e.target],
        [e.target, e.source],
      ]) {
        if (frontier.includes(from) && !keep.has(to)) {
          keep.add(to);
          next.push(to);
        }
      }
    }
    frontier = next;
  }
  return {
    nodes: g.nodes.filter((n) => keep.has(n.id)),
    edges: g.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
  };
}

/**
 * Color slots for categories: the three largest get slots 0-2, everything else is "Other".
 * Three is the most a scatter-like chart can carry and stay distinguishable for colour-blind readers.
 */
export function categoryColors(nodes: GraphNode[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of nodes) counts.set(n.category, (counts.get(n.category) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);
  return new Map(ranked.map(([c], i) => [c, i]));
}
