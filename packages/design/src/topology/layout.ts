// The topology's layout (DS-39): pure and deterministic — a layered
// graph, columns by the caller's layer order, rows spread evenly
// within a column. No physics, no randomness: two renders of the same
// graph are the same picture, which the archive's byte-stability
// contract already demands, and a person reading the graph sees
// structure, not a simulation's mood.

export interface TopologyNode {
  readonly href?: string | undefined;
  readonly id: string;
  // The layer the node sits in — the caller's own grouping word
  // ("machines", "workloads"), which names the columns.
  readonly layer: string;
  readonly label: string;
  // The shared status vocabulary: a node's word is its label, and
  // the colour reinforces — never carries — it.
  readonly status?:
    | "danger"
    | "info"
    | "neutral"
    | "ok"
    | "unknown"
    | "warn"
    | undefined;
}

export interface TopologyEdge {
  // Traffic weight, 0 to 1, as the line's thickness. Absent is a
  // quiet edge, never a zero-thickness lie.
  readonly from: string;
  readonly to: string;
  readonly weight?: number | undefined;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

interface NodeLayout {
  readonly node: TopologyNode;
  readonly position: Point;
}

interface EdgeLayout {
  // The edge's path, as an svg d attribute: a horizontal cubic between
  // the columns, curving up or down with the row offset so crossings
  // read as crossings.
  readonly d: string;
  readonly edge: TopologyEdge;
  readonly thickness: number;
}

export interface TopologyLayout {
  readonly edges: readonly EdgeLayout[];
  // The drawing's extent, in viewBox units, so the caller's pan and
  // zoom can clamp against the real bounds.
  readonly height: number;
  readonly nodes: readonly NodeLayout[];
  readonly width: number;
}

// The column spacing, as decisions: a column is one quarter wider
// than the widest label needs, and rows sit a label and a half apart,
// so edges have room to breathe between rows.
const COLUMN_GAP = 240;
const ROW_GAP = 96;
const PADDING = 48;

// The minimum thickness a drawn edge keeps: a quiet edge is thin, an
// absent weight is not invisible.
const MIN_THICKNESS = 1;
const WEIGHT_SCALE = 4;

export const layoutTopology = (
  nodes: readonly TopologyNode[],
  edges: readonly TopologyEdge[]
): TopologyLayout => {
  // The caller's first-seen order is the columns' order: the caller
  // knows what reads left-to-right.
  const columns: string[] = [];
  for (const node of nodes) {
    if (!columns.includes(node.layer)) {
      columns.push(node.layer);
    }
  }
  const byLayer = new Map<string, TopologyNode[]>();
  for (const node of nodes) {
    const bucket = byLayer.get(node.layer) ?? [];
    bucket.push(node);
    byLayer.set(node.layer, bucket);
  }
  const positions = new Map<string, Point>();
  const nodeLayouts: NodeLayout[] = [];
  for (const [column, layer] of columns.entries()) {
    const members = byLayer.get(layer) ?? [];
    for (const [row, node] of members.entries()) {
      const position = {
        x: PADDING + column * COLUMN_GAP,
        y: PADDING + row * ROW_GAP,
      };
      positions.set(node.id, position);
      nodeLayouts.push({ node, position });
    }
  }
  let rows = 0;
  for (const members of byLayer.values()) {
    rows = Math.max(rows, members.length);
  }
  const width = PADDING * 2 + Math.max(0, columns.length - 1) * COLUMN_GAP;
  const height = PADDING * 2 + Math.max(0, rows - 1) * ROW_GAP;
  const edgeLayouts: EdgeLayout[] = [];
  for (const edge of edges) {
    const from = positions.get(edge.from);
    const to = positions.get(edge.to);
    if (from === undefined || to === undefined) {
      continue;
    }
    const midX = (from.x + to.x) / 2;
    edgeLayouts.push({
      d:
        `M ${from.x} ${from.y} ` +
        `C ${midX} ${from.y}, ${midX} ${to.y}, ${to.x} ${to.y}`,
      edge,
      thickness: MIN_THICKNESS + (edge.weight ?? 0) * WEIGHT_SCALE,
    });
  }
  return { edges: edgeLayouts, height, nodes: nodeLayouts, width };
};
