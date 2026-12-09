import type { Annotation, AnnotationKind, InkElement, InterpretOptions, Layout, LayoutNode, Point, Rect } from "./types";
import { inkAbsolutePoints, inkBBox, pointInPolygon, polylineLength, rectCenter, rectContainsPoint, rectExpand, rectGap, rectPolylineGap, rectUnion, segmentIntersectsRect, segmentsIntersect } from "./geometry";

export const CLOSE_GAP_MIN = 30;
export const SNAP = 24;
export const CLUSTER_GAP = 40;
export const ATTACH_GAP = 80;
export const NEAR_NODE = 120;
/** 手畫封閉筆畫至少要這麼大才算「新節點」，否則視為手寫字（例如「口」） */
export const NEW_NODE_MIN = 90;
/** 提議連線的起訖點距離下限，避免相鄰節點間的手寫被當成連線 */
export const CONNECT_MIN = 48;

type Draft = Omit<Annotation, "id" | "isNew"> & { _pts?: Point[] };

function distance(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y); }

function midpoint(points: Point[]): Point | undefined {
  if (!points.length) return undefined;
  const half = polylineLength(points) / 2;
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const length = distance(points[i - 1], points[i]);
    if (walked + length >= half && length > 0) {
      const t = (half - walked) / length;
      return { x: points[i - 1].x + t * (points[i].x - points[i - 1].x), y: points[i - 1].y + t * (points[i].y - points[i - 1].y) };
    }
    walked += length;
  }
  return points[points.length - 1];
}

function samples(rect: Rect): Point[] {
  return Array.from({ length: 25 }, (_, i) => ({ x: rect.x + rect.w * (i % 5) / 4, y: rect.y + rect.h * Math.floor(i / 5) / 4 }));
}

function overlapArea(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
}

function closestNode(layout: Layout, rect: Rect, maxGap: number): LayoutNode | undefined {
  return [...layout.nodes].filter(n => rectGap(rect, n.rect) <= maxGap).sort((a, b) =>
    rectGap(rect, a.rect) - rectGap(rect, b.rect) ||
    distance(rectCenter(rect), rectCenter(a.rect)) - distance(rectCenter(rect), rectCenter(b.rect)) ||
    a.id.localeCompare(b.id))[0];
}

function snapNode(layout: Layout, point: Point): LayoutNode | undefined {
  return [...layout.nodes].filter(n => rectContainsPoint(rectExpand(n.rect, SNAP), point)).sort((a, b) =>
    distance(point, rectCenter(a.rect)) - distance(point, rectCenter(b.rect)) || a.id.localeCompare(b.id))[0];
}

function draft(kind: AnnotationKind, elements: InkElement[], nodes: string[] = [], edges: string[] = [], confidence = 0.5, needsCrop = false): Draft {
  return {
    kind, elementIds: elements.map(e => e.id), bbox: elements.map(inkBBox).reduce(rectUnion),
    nodes, edges, confidence, needsCrop,
  };
}

/** 線狀標註（連線、劃掉）用到筆畫本身的距離，其他用外框距離 */
function gapTo(a: Draft, rect: Rect): number {
  if (a._pts && (a.kind === "connect" || a.kind === "strike")) return rectPolylineGap(rect, a._pts);
  return rectGap(a.bbox, rect);
}

function attach(targets: Draft[], rect: Rect): Draft | undefined {
  return targets.filter(a => ["circle", "new-node", "strike", "connect"].includes(a.kind) && gapTo(a, rect) <= ATTACH_GAP)
    .sort((a, b) => gapTo(a, rect) - gapTo(b, rect) ||
      a.elementIds.slice().sort()[0].localeCompare(b.elementIds.slice().sort()[0]))[0];
}

function addTo(target: Draft, elements: InkElement[], crop: boolean): void {
  for (const el of elements) {
    target.elementIds.push(el.id);
    target.bbox = rectUnion(target.bbox, inkBBox(el));
    if (el.type === "text") target.text = [target.text, el.text ?? ""].filter(Boolean).join("\n");
  }
  target.needsCrop ||= crop;
}

function closed(el: InkElement, points: Point[], bbox: Rect): boolean {
  if (el.type === "rectangle" || el.type === "ellipse" || el.type === "diamond") return true;
  if (el.type === "arrow" || el.type === "text" || points.length < 3) return false;
  const diagonal = Math.hypot(bbox.w, bbox.h);
  return bbox.w >= 20 && bbox.h >= 20 &&
    distance(points[0], points[points.length - 1]) <= Math.max(CLOSE_GAP_MIN, 0.25 * diagonal) &&
    polylineLength(points) >= 1.5 * diagonal;
}

function strokeCrossesEdge(points: Point[], edgePoints: Point[]): boolean {
  for (let i = 1; i < points.length; i++) {
    for (let j = 1; j < edgePoints.length; j++) {
      if (segmentsIntersect(points[i - 1], points[i], edgePoints[j - 1], edgePoints[j])) return true;
    }
  }
  return false;
}

export function interpret(ink: InkElement[], layout: Layout, opts?: InterpretOptions): Annotation[] {
  const elements = ink.filter(el => !el.isDeleted && (el.type === "text" || Math.max(inkBBox(el).w, inkBBox(el).h) >= 3));
  const byId = new Map(elements.map(el => [el.id, el]));
  const annotations: Draft[] = [];
  const pending: InkElement[] = [];
  const texts = elements.filter(el => el.type === "text");
  const absorbed = new Set<string>();

  for (const el of elements) {
    if (el.type === "text") continue;
    const points = inkAbsolutePoints(el);
    const bbox = inkBBox(el);
    if (closed(el, points, bbox)) {
      const centerInside = new Map(layout.nodes.map(node => [node.id, pointInPolygon(rectCenter(node.rect), points)]));
      const insideSamples = new Map(layout.nodes.map(node => [node.id, samples(node.rect).filter(p => pointInPolygon(p, points)).length]));
      const nodes = layout.nodes.filter(n => centerInside.get(n.id) || (insideSamples.get(n.id) ?? 0) >= 13).map(n => n.id);
      const edges = layout.edges.filter(edge => { const p = midpoint(edge.points); return p && pointInPolygon(p, points); }).map(edge => edge.key);
      if (nodes.length || edges.length) {
        annotations.push(draft("circle", [el], nodes, edges, nodes.every(id => centerInside.get(id)) ? 0.9 : 0.7, false));
      } else {
        const overlaps = layout.nodes.filter(n => (insideSamples.get(n.id) ?? 0) > 0 || overlapArea(bbox, n.rect) > 0.3 * n.rect.w * n.rect.h);
        if (overlaps.length) {
          overlaps.sort((a, b) => overlapArea(bbox, b.rect) - overlapArea(bbox, a.rect) || a.id.localeCompare(b.id));
          annotations.push(draft("mark", [el], [overlaps[0].id], [], 0.6, true));
        } else if (el.type === "freedraw" && Math.max(bbox.w, bbox.h) < NEW_NODE_MIN) {
          // 小的封閉筆畫多半是手寫字的一部分
          pending.push(el);
        } else {
          const d = draft("new-node", [el], [], [], 0.8, true);
          for (const text of texts) {
            if (!absorbed.has(text.id) && pointInPolygon(rectCenter(inkBBox(text)), points)) {
              addTo(d, [text], false);
              absorbed.add(text.id);
            }
          }
          annotations.push(d);
        }
      }
      continue;
    }

    if (points.length < 2) { pending.push(el); continue; }
    const start = points[0];
    const end = points[points.length - 1];
    const startNode = snapNode(layout, start);
    const endNode = snapNode(layout, end);
    if (startNode && endNode && startNode.id !== endNode.id && distance(start, end) >= CONNECT_MIN) {
      const d = draft("connect", [el], [startNode.id, endNode.id], [], el.type === "arrow" ? 0.9 : 0.7, false);
      d.from = startNode.id;
      d.to = endNode.id;
      d._pts = points;
      annotations.push(d);
      continue;
    }
    const straight = polylineLength(points) <= 1.6 * distance(start, end);
    const crossedNodes = straight ? layout.nodes.filter(n => !rectContainsPoint(n.rect, start) && !rectContainsPoint(n.rect, end) &&
      points.slice(1).some((p, i) => segmentIntersectsRect(points[i], p, n.rect))).map(n => n.id) : [];
    const crossedEdges = straight ? layout.edges.filter(edge => strokeCrossesEdge(points, edge.points)).map(edge => edge.key) : [];
    if (straight && (crossedNodes.length || crossedEdges.length)) {
      const d = draft("strike", [el], crossedNodes, crossedEdges, 0.75, false);
      d._pts = points;
      annotations.push(d);
    }
    else pending.push(el);
  }

  // A disjoint-set traversal keeps clustering transitive and independent of input order.
  const seen = new Set<string>();
  for (const first of [...pending].sort((a, b) => a.id.localeCompare(b.id))) {
    if (seen.has(first.id)) continue;
    const cluster: InkElement[] = [];
    const queue = [first];
    seen.add(first.id);
    while (queue.length) {
      const el = queue.shift()!;
      cluster.push(el);
      for (const other of pending) {
        if (!seen.has(other.id) && rectGap(inkBBox(el), inkBBox(other)) <= CLUSTER_GAP) {
          seen.add(other.id);
          queue.push(other);
        }
      }
    }
    cluster.sort((a, b) => a.id.localeCompare(b.id));
    const box = cluster.map(inkBBox).reduce(rectUnion);
    const target = attach(annotations, box);
    if (target) addTo(target, cluster, true);
    else {
      const near = closestNode(layout, box, NEAR_NODE);
      annotations.push(draft(near ? "mark" : "note", cluster, near ? [near.id] : [], [], near ? 0.6 : 0.5, true));
    }
  }

  for (const el of texts) {
    if (absorbed.has(el.id)) continue;
    const box = inkBBox(el);
    const target = attach(annotations, box);
    if (target) addTo(target, [el], false);
    else {
      const near = closestNode(layout, box, NEAR_NODE);
      const d = draft("note", [el], near ? [near.id] : [], [], 0.9, false);
      d.text = el.text ?? "";
      annotations.push(d);
    }
  }

  const previousVersions = opts?.previousVersions;
  return annotations.map(({ _pts, ...d }) => {
    void _pts;
    const elementIds = [...new Set(d.elementIds)].sort();
    // 文字依閱讀順序（上到下、左到右）合併，和輸入順序無關
    // 框或箭頭內的名稱（Excalidraw 綁定的文字）排最前面，其餘文字依閱讀順序
    const els = elementIds.map(id => byId.get(id)!);
    const labels = els.filter(el => el.type !== "text" && el.text);
    const textEls = els.filter(el => el.type === "text");
    if (labels.length || textEls.length) {
      const byPos = (a: InkElement, b: InkElement) => {
        const ba = inkBBox(a), bb = inkBBox(b);
        return ba.y - bb.y || ba.x - bb.x || a.id.localeCompare(b.id);
      };
      d.text = [...labels.sort(byPos), ...textEls.sort(byPos)].map(el => el.text ?? "").filter(Boolean).join("\n");
    }
    return {
      ...d, id: `a-${elementIds[0]}`, elementIds,
      nodes: [...new Set(d.nodes)].sort(), edges: [...new Set(d.edges)].sort(),
      isNew: previousVersions === undefined || elementIds.some(id =>
        !Object.prototype.hasOwnProperty.call(previousVersions, id) || previousVersions[id] !== byId.get(id)?.version),
    };
  }).sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x || a.id.localeCompare(b.id));
}
