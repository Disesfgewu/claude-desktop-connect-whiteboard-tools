import type { InkElement, Point, Rect } from "./types";

export function rectUnion(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function rectExpand(rect: Rect, pad: number): Rect {
  return { x: rect.x - pad, y: rect.y - pad, w: rect.w + 2 * pad, h: rect.h + 2 * pad };
}

export function rectContainsPoint(rect: Rect, p: Point): boolean {
  return p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h;
}

export function rectCenter(rect: Rect): Point {
  return { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
}

export function rectIntersects(a: Rect, b: Rect): boolean {
  return a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
}

export function rectGap(a: Rect, b: Rect): number {
  const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w), 0);
  const dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h), 0);
  return Math.hypot(dx, dy);
}

export function distPointToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function orientation(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const o1 = orientation(a, b, c);
  const o2 = orientation(a, b, d);
  const o3 = orientation(c, d, a);
  const o4 = orientation(c, d, b);
  const eps = 1e-9;
  if (Math.abs(o1) <= eps && distPointToSegment(c, a, b) <= eps) return true;
  if (Math.abs(o2) <= eps && distPointToSegment(d, a, b) <= eps) return true;
  if (Math.abs(o3) <= eps && distPointToSegment(a, c, d) <= eps) return true;
  if (Math.abs(o4) <= eps && distPointToSegment(b, c, d) <= eps) return true;
  return (o1 > 0) !== (o2 > 0) && (o3 > 0) !== (o4 > 0);
}

export function segmentIntersectsRect(a: Point, b: Point, rect: Rect): boolean {
  if (rectContainsPoint(rect, a) || rectContainsPoint(rect, b)) return true;
  const corners: Point[] = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x + rect.w, y: rect.y + rect.h },
    { x: rect.x, y: rect.y + rect.h },
  ];
  return corners.some((p, i) => segmentsIntersect(a, b, p, corners[(i + 1) % 4]));
}

export function pointInPolygon(p: Point, poly: Point[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j];
    const b = poly[i];
    if (distPointToSegment(p, a, b) <= 1e-9) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function polylineLength(points: Point[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return length;
}

export function inkAbsolutePoints(el: InkElement): Point[] {
  if (el.type === "freedraw" || el.type === "line" || el.type === "arrow") {
    return (el.points ?? []).map(p => ({ x: el.x + p.x, y: el.y + p.y }));
  }
  const { x, y, width: w, height: h } = el;
  if (el.type === "diamond") return [
    { x: x + w / 2, y }, { x: x + w, y: y + h / 2 },
    { x: x + w / 2, y: y + h }, { x, y: y + h / 2 },
  ];
  if (el.type === "ellipse") return Array.from({ length: 24 }, (_, i) => {
    const angle = 2 * Math.PI * i / 24;
    return { x: x + w / 2 + w / 2 * Math.cos(angle), y: y + h / 2 + h / 2 * Math.sin(angle) };
  });
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}

export function inkBBox(el: InkElement): Rect {
  if (el.type === "text") {
    return {
      x: Math.min(el.x, el.x + el.width),
      y: Math.min(el.y, el.y + el.height),
      w: Math.abs(el.width),
      h: Math.abs(el.height),
    };
  }
  const points = inkAbsolutePoints(el);
  if (points.length === 0) return { x: el.x, y: el.y, w: 0, h: 0 };
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** 矩形與折線之間的最短距離（相交時為 0） */
export function rectPolylineGap(rect: Rect, points: Point[]): number {
  if (!points.length) return Infinity;
  if (points.length === 1) return rectGap(rect, { x: points[0].x, y: points[0].y, w: 0, h: 0 });
  const corners = [
    { x: rect.x, y: rect.y },
    { x: rect.x + rect.w, y: rect.y },
    { x: rect.x, y: rect.y + rect.h },
    { x: rect.x + rect.w, y: rect.y + rect.h },
  ];
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (segmentIntersectsRect(a, b, rect)) return 0;
    for (const c of corners) best = Math.min(best, distPointToSegment(c, a, b));
    for (const p of [a, b]) best = Math.min(best, rectGap(rect, { x: p.x, y: p.y, w: 0, h: 0 }));
  }
  return best;
}
