// 架構模型 → 架構層幾何（帶狀區、節點方框、連線折線）。
// 純函式，伺服器與網頁共用，保證兩邊算出同一份座標。
import type {
  ArchModel,
  ArchNode,
  Layout,
  LayoutBand,
  LayoutEdge,
  LayoutNode,
  NodeShape,
  Point,
  Rect,
} from "./types";

export const BAND_HEADER_W = 190;
export const CELL_W = 290;
export const CELL_H = 150;
export const BAND_PAD_Y = 36;
export const BAND_GAP = 28;
export const AUTO_WRAP_COLS = 6;

const SIZE: Record<NodeShape, { w: number; h: number }> = {
  rectangle: { w: 230, h: 88 },
  diamond: { w: 230, h: 116 },
  ellipse: { w: 220, h: 88 },
};

export function shapeOf(node: ArchNode): NodeShape {
  if (node.kind === "decision") return "diamond";
  if (node.kind === "terminal") return "ellipse";
  return "rectangle";
}

/** 沒有 pos 的節點依出現順序補上格位，不和既有格位衝突 */
function assignPositions(nodes: ArchNode[]): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const used = new Set<string>();
  for (const n of nodes) {
    if (Array.isArray(n.pos) && n.pos.length === 2) {
      const p: [number, number] = [
        Math.max(0, Math.round(Number(n.pos[0]) || 0)),
        Math.max(0, Math.round(Number(n.pos[1]) || 0)),
      ];
      // 兩個節點寫了同一格：後面的往右找空格，避免重疊
      while (used.has(p.join(","))) p[1]++;
      out.set(n.id, p);
      used.add(p.join(","));
    }
  }
  let cursor = 0;
  for (const n of nodes) {
    if (out.has(n.id)) continue;
    let p: [number, number];
    do {
      p = [Math.floor(cursor / AUTO_WRAP_COLS), cursor % AUTO_WRAP_COLS];
      cursor++;
    } while (used.has(p.join(",")));
    used.add(p.join(","));
    out.set(n.id, p);
  }
  return out;
}

export function computeLayout(model: ArchModel): Layout {
  const bandOrder: { id: string; name: string }[] = model.bands.map((b) => ({ id: b.id, name: b.name }));
  for (const n of model.nodes) {
    const id = n.band ?? "";
    if (!bandOrder.some((b) => b.id === id)) bandOrder.push({ id, name: id });
  }

  const grouped = new Map<string, ArchNode[]>();
  for (const b of bandOrder) grouped.set(b.id, []);
  for (const n of model.nodes) grouped.get(n.band ?? "")!.push(n);

  const positions = new Map<string, [number, number]>();
  let maxCols = 1;
  for (const [, ns] of grouped) {
    const pos = assignPositions(ns);
    for (const [id, p] of pos) {
      positions.set(id, p);
      maxCols = Math.max(maxCols, p[1] + 1);
    }
  }

  const width = BAND_HEADER_W + maxCols * CELL_W;
  const bands: LayoutBand[] = [];
  const nodes: LayoutNode[] = [];
  let y = 0;
  for (const b of bandOrder) {
    const ns = grouped.get(b.id)!;
    if (ns.length === 0) continue;
    const rows = Math.max(...ns.map((n) => positions.get(n.id)![0])) + 1;
    const h = rows * CELL_H + BAND_PAD_Y;
    bands.push({ id: b.id, name: b.name, rect: { x: 0, y, w: width, h } });
    for (const n of ns) {
      const [row, col] = positions.get(n.id)!;
      const shape = shapeOf(n);
      const s = SIZE[shape];
      nodes.push({
        id: n.id,
        shape,
        rect: {
          x: BAND_HEADER_W + col * CELL_W + (CELL_W - s.w) / 2,
          y: y + BAND_PAD_Y / 2 + row * CELL_H + (CELL_H - s.h) / 2,
          w: s.w,
          h: s.h,
        },
      });
    }
    y += h + BAND_GAP;
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const cells = new Map<string, Cell>();
  for (const n of nodes) {
    const node = model.nodes.find((x) => x.id === n.id)!;
    const band = bands.find((b) => b.id === (node.band ?? ""))!;
    const [row, col] = positions.get(n.id)!;
    cells.set(n.id, { row, col, band, top: band.rect.y + BAND_PAD_Y / 2 + row * CELL_H });
  }
  const seen = new Map<string, number>();
  const edges: LayoutEdge[] = [];
  model.edges.forEach((e, idx) => {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b || a === b) return;
    const base = `${e.from}->${e.to}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const key = count === 1 ? base : `${base}#${count}`;
    edges.push({
      key,
      from: e.from,
      to: e.to,
      label: e.label || undefined,
      type: e.type,
      points: route(a, b, cells.get(a.id)!, cells.get(b.id)!, nodes, lane(idx, count), parallel(count)),
    });
  });

  return {
    nodes,
    bands,
    edges,
    bounds: { x: 0, y: 0, w: width, h: Math.max(0, y - BAND_GAP) },
  };
}

function center(r: Rect): Point {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** 形狀在水平線 y 上的左緣 x（菱形、橢圓要沿著邊緣算） */
function leftEdgeX(n: LayoutNode, y: number): number {
  const c = center(n.rect);
  const hw = n.rect.w / 2;
  const t = Math.min(1, Math.abs(y - c.y) / (n.rect.h / 2));
  if (n.shape === "diamond") return c.x - hw * (1 - t);
  if (n.shape === "ellipse") return c.x - hw * Math.sqrt(1 - t * t);
  return n.rect.x;
}

function rightEdgeX(n: LayoutNode, y: number): number {
  return 2 * (n.rect.x + n.rect.w / 2) - leftEdgeX(n, y);
}

/** 形狀在垂直線 x 上的上緣或下緣 y */
function vEdgeY(n: LayoutNode, x: number, bottom: boolean): number {
  const c = center(n.rect);
  const hh = n.rect.h / 2;
  const t = Math.min(1, Math.abs(x - c.x) / (n.rect.w / 2));
  let d = hh;
  if (n.shape === "diamond") d = hh * (1 - t);
  if (n.shape === "ellipse") d = hh * Math.sqrt(1 - t * t);
  return bottom ? c.y + d : c.y - d;
}

interface Cell {
  row: number;
  col: number;
  band: LayoutBand;
  /** 格子上緣的 y */
  top: number;
}

/** 平行線段錯開的位移，避免多條連線疊在同一條通道上 */
/** 同一對節點的第 n 條直線連線：0、+12、-12、+24、-24… */
function parallel(count: number): number {
  if (count <= 1) return 0;
  const k = Math.ceil((count - 1) / 2) * 12;
  return count % 2 === 0 ? k : -k;
}

function lane(idx: number, count: number): number {
  return (((idx * 7) % 5) - 2) * 6 + (count - 1) * 10;
}

/** 兩點之間的線段是否穿過除了起訖點以外的節點 */
function blocked(p: Point, q: Point, nodes: LayoutNode[], skip: Set<string>): boolean {
  const x1 = Math.min(p.x, q.x), x2 = Math.max(p.x, q.x);
  const y1 = Math.min(p.y, q.y), y2 = Math.max(p.y, q.y);
  return nodes.some(
    (n) => !skip.has(n.id) && x1 < n.rect.x + n.rect.w && x2 > n.rect.x && y1 < n.rect.y + n.rect.h && y2 > n.rect.y,
  );
}

/**
 * 直角繞線：連線只走格子之間的通道（格線），不穿過其他節點。
 * - 同列相鄰、或同欄中間沒有節點：直線
 * - 其他：離開起點 → 起點上方或下方的水平通道 → 終點左側的垂直通道 → 從左側進入終點
 */
function route(a: LayoutNode, b: LayoutNode, ca: Cell, cb: Cell, nodes: LayoutNode[], off: number, par: number): Point[] {
  const A = center(a.rect);
  const B = center(b.rect);
  const skip = new Set([a.id, b.id]);

  // 同一列：左右直線（平行的多條線上下錯開）
  if (Math.abs(A.y - B.y) < 1) {
    const y = A.y + par;
    const p = { x: A.x < B.x ? rightEdgeX(a, y) : leftEdgeX(a, y), y };
    const q = { x: A.x < B.x ? leftEdgeX(b, y) : rightEdgeX(b, y), y };
    if (!blocked(p, q, nodes, skip)) return [p, q];
  }
  // 同一欄：上下直線
  if (Math.abs(A.x - B.x) < 1) {
    const down = B.y > A.y;
    const x = A.x + par;
    const p = { x, y: vEdgeY(a, x, down) };
    const q = { x, y: vEdgeY(b, x, !down) };
    if (!blocked(p, q, nodes, skip)) return [p, q];
  }

  const down = B.y > A.y;
  // 起點所在格子的上緣或下緣（格線就是通道）
  const hy = (down ? ca.top + CELL_H : ca.top) + off;
  const exit = { x: A.x + off, y: vEdgeY(a, A.x + off, down) };
  // 終點左側的垂直通道
  const vx = BAND_HEADER_W + cb.col * CELL_W + off;
  const enterY = B.y + off / 2;
  const pts: Point[] = [exit, { x: exit.x, y: hy }, { x: vx, y: hy }, { x: vx, y: enterY }, { x: leftEdgeX(b, enterY), y: enterY }];
  return simplify(pts);
}

/** 去掉重複點與共線的中間點 */
function simplify(pts: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of pts) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5) continue;
    out.push(p);
  }
  for (let i = out.length - 2; i > 0; i--) {
    const [p, q, r] = [out[i - 1], out[i], out[i + 1]];
    if ((Math.abs(p.x - q.x) < 0.5 && Math.abs(q.x - r.x) < 0.5) || (Math.abs(p.y - q.y) < 0.5 && Math.abs(q.y - r.y) < 0.5)) {
      out.splice(i, 1);
    }
  }
  return out;
}
