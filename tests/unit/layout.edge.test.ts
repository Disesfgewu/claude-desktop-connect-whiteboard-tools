import { describe, expect, it } from "vitest";
import { computeLayout } from "../../shared/layout";
import type { ArchModel, Layout, Point, Rect } from "../../shared/types";

const model = (nodes: ArchModel["nodes"], edges: ArchModel["edges"] = [], bands: ArchModel["bands"] = []): ArchModel => ({ nodes, edges, bands });
function intersects(p: Point, q: Point, r: Rect): boolean {
  // Axis-aligned segment vs shrunken rectangle, including segment endpoints.
  const x1 = Math.min(p.x, q.x), x2 = Math.max(p.x, q.x), y1 = Math.min(p.y, q.y), y2 = Math.max(p.y, q.y);
  if (Math.abs(p.x - q.x) < 0.01) return p.x >= r.x && p.x <= r.x + r.w && y2 >= r.y && y1 <= r.y + r.h;
  if (Math.abs(p.y - q.y) < 0.01) return p.y >= r.y && p.y <= r.y + r.h && x2 >= r.x && x1 <= r.x + r.w;
  return true;
}
function violations(layout: Layout): string[] {
  const bad: string[] = [];
  for (const e of layout.edges) for (let i = 1; i < e.points.length; i++) for (const n of layout.nodes) {
    if (n.id === e.from || n.id === e.to) continue;
    if (intersects(e.points[i - 1], e.points[i], { x: n.rect.x + 2, y: n.rect.y + 2, w: n.rect.w - 4, h: n.rect.h - 4 })) bad.push(`${e.key}:${n.id}`);
  }
  return bad;
}
function random(seed: number) { let x = seed >>> 0; return () => { x = (x * 1664525 + 1013904223) >>> 0; return x / 0x100000000; }; }
function assertOrthogonal(l: Layout) { expect(l.edges.every((e) => e.points.length >= 2 && e.points.slice(1).every((p, i) => Math.abs(p.x - e.points[i].x) < 0.5 || Math.abs(p.y - e.points[i].y) < 0.5))).toBe(true); }
function assertBounds(l: Layout) {
  for (const n of l.nodes) { expect(n.rect.x).toBeGreaterThanOrEqual(l.bounds.x); expect(n.rect.y).toBeGreaterThanOrEqual(l.bounds.y); expect(n.rect.x + n.rect.w).toBeLessThanOrEqual(l.bounds.x + l.bounds.w); expect(n.rect.y + n.rect.h).toBeLessThanOrEqual(l.bounds.y + l.bounds.h); }
  for (const b of l.bands) { expect(b.rect.x).toBeGreaterThanOrEqual(l.bounds.x); expect(b.rect.y + b.rect.h).toBeLessThanOrEqual(l.bounds.y + l.bounds.h); }
  for (const e of l.edges) for (const p of e.points) { expect(p.x).toBeGreaterThanOrEqual(l.bounds.x); expect(p.y).toBeGreaterThanOrEqual(l.bounds.y); expect(p.x).toBeLessThanOrEqual(l.bounds.x + l.bounds.w); expect(p.y).toBeLessThanOrEqual(l.bounds.y + l.bounds.h); }
}

describe("computeLayout edge cases", () => {
  it("handles empty model with zero height", () => expect(computeLayout(model([]))).toMatchObject({ nodes: [], edges: [], bands: [], bounds: { h: 0 } }));
  it("places a single node", () => expect(computeLayout(model([{ id: "a", title: "a" }])).nodes).toHaveLength(1));
  it("creates a band for an unbanded node", () => expect(computeLayout(model([{ id: "a", title: "a" }])).bands.map((b) => b.id)).toEqual([""]));
  it("creates a band for undeclared node band", () => expect(computeLayout(model([{ id: "a", title: "a", band: "new" }])).bands[0].id).toBe("new"));
  it("skips declared empty bands", () => expect(computeLayout(model([{ id: "a", title: "a", band: "x" }], [], [{ id: "empty", name: "empty" }, { id: "x", name: "x" }])).bands.map((b) => b.id)).toEqual(["x"]));
  it("prevents overlap for duplicate explicit cells", () => {
    const l = computeLayout(model([0, 1].map((i) => ({ id: `n${i}`, title: "n", band: "x", pos: [0, 0] as [number, number] }))));
    const [a, b] = l.nodes; expect(a.rect.x + a.rect.w <= b.rect.x || b.rect.x + b.rect.w <= a.rect.x || a.rect.y + a.rect.h <= b.rect.y || b.rect.y + b.rect.h <= a.rect.y).toBe(true);
  });
  it.each([[-2, -3], [1.5, 2.25], [0, 50]])("handles unusual position %j", (row, col) => {
    const l = computeLayout(model([{ id: "a", title: "a", pos: [row, col] }])); expect(l.nodes).toHaveLength(1); expect(l.bounds.w).toBeGreaterThan(0);
    if (col === 50) expect(l.bounds.w).toBeGreaterThan(10000);
  });
  it("fills free cells without colliding with explicit positions", () => {
    const l = computeLayout(model([{ id: "fixed", title: "f", pos: [0, 0] }, { id: "auto", title: "a" }, { id: "also-fixed", title: "b", pos: [0, 1] }]));
    const rects = l.nodes.map((n) => n.rect); expect(new Set(rects.map((r) => `${r.x},${r.y}`)).size).toBe(3);
  });
  it("skips dangling and self-loop edges", () => expect(computeLayout(model([{ id: "a", title: "a" }], [{ from: "a", to: "missing" }, { from: "a", to: "a" }])).edges).toEqual([]));
  it("gives duplicate edges distinct keys and routes", () => {
    const l = computeLayout(model([{ id: "a", title: "a" }, { id: "b", title: "b" }], Array.from({ length: 3 }, () => ({ from: "a", to: "b" }))));
    expect(l.edges.map((e) => e.key)).toEqual(["a->b", "a->b#2", "a->b#3"]); expect(new Set(l.edges.map((e) => JSON.stringify(e.points))).size).toBe(3);
  });
  it("routes dense seeded 6 by 6 grid orthogonally around all other nodes", () => {
    const nodes = Array.from({ length: 36 }, (_, i) => ({ id: `n${i}`, title: `n${i}`, band: "x", pos: [Math.floor(i / 6), i % 6] as [number, number] }));
    const rng = random(9042), edges = Array.from({ length: 200 }, () => { const a = Math.floor(rng() * 36), b = Math.floor(rng() * 36); return { from: `n${a}`, to: `n${b}` }; });
    const l = computeLayout(model(nodes, edges)); assertOrthogonal(l); expect(violations(l)).toEqual([]);
  });
  it("routes seeded forward and backward across eight bands", () => {
    const nodes = Array.from({ length: 8 * 18 }, (_, i) => ({ id: `n${i}`, title: "n", band: `b${Math.floor(i / 18)}`, pos: [Math.floor((i % 18) / 6), i % 6] as [number, number] }));
    const rng = random(117), edges = Array.from({ length: 120 }, () => { const a = Math.floor(rng() * nodes.length), b = Math.floor(rng() * nodes.length); return { from: `n${a}`, to: `n${b}` }; });
    const l = computeLayout(model(nodes, edges)); assertOrthogonal(l); expect(violations(l)).toEqual([]);
  });
  it("routes mixed diamonds and ellipses with no unrelated node crossings", () => {
    const nodes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, title: "n", kind: i % 3 === 0 ? "decision" : i % 3 === 1 ? "terminal" : "process", pos: [Math.floor(i / 4), i % 4] as [number, number] }));
    const l = computeLayout(model(nodes, nodes.slice(0, 10).map((n, i) => ({ from: n.id, to: nodes[(i + 5) % 12].id })))); assertOrthogonal(l); expect(violations(l)).toEqual([]);
  });
  it("places edge endpoints on source and target boundaries", () => {
    const l = computeLayout(model([{ id: "a", title: "a" }, { id: "b", title: "b", pos: [0, 2] }], [{ from: "a", to: "b" }])); const e = l.edges[0], a = l.nodes[0], b = l.nodes[1];
    expect(Math.min(Math.abs(e.points[0].x - a.rect.x), Math.abs(e.points[0].x - (a.rect.x + a.rect.w)), Math.abs(e.points[0].y - a.rect.y), Math.abs(e.points[0].y - (a.rect.y + a.rect.h)))).toBeLessThanOrEqual(1);
    const p = e.points.at(-1)!; expect(Math.min(Math.abs(p.x - b.rect.x), Math.abs(p.x - (b.rect.x + b.rect.w)), Math.abs(p.y - b.rect.y), Math.abs(p.y - (b.rect.y + b.rect.h)))).toBeLessThanOrEqual(1);
  });
  it.each(["decision", "terminal"]) ("ends on %s shape boundary", (kind) => {
    const l = computeLayout(model([{ id: "a", title: "a" }, { id: "b", title: "b", kind, pos: [0, 2] }], [{ from: "a", to: "b" }])); const b = l.nodes[1], p = l.edges[0].points.at(-1)!;
    const nx = Math.abs((p.x - (b.rect.x + b.rect.w / 2)) / (b.rect.w / 2)), ny = Math.abs((p.y - (b.rect.y + b.rect.h / 2)) / (b.rect.h / 2));
    expect(kind === "decision" ? nx + ny : nx * nx + ny * ny).toBeCloseTo(1, 5);
  });
  it("is deterministic and ignores object key order", () => {
    const a = model([{ id: "a", title: "a", band: "x", pos: [0, 0] }, { id: "b", title: "b", band: "x", pos: [1, 2] }], [{ from: "a", to: "b" }], [{ id: "x", name: "X" }]);
    const b = { edges: a.edges.map((e) => ({ to: e.to, from: e.from })), nodes: a.nodes.map((n) => ({ pos: n.pos, band: n.band, title: n.title, id: n.id })), bands: a.bands.map((x) => ({ name: x.name, id: x.id })) } as ArchModel;
    expect(computeLayout(a)).toEqual(computeLayout(a)); expect(computeLayout(a)).toEqual(computeLayout(b));
  });
  it("stacks bands without overlap and contains nodes in their band", () => {
    const l = computeLayout(model([0, 1, 2].map((i) => ({ id: `n${i}`, title: "n", band: `b${i}` })), [], [0, 1, 2].map((i) => ({ id: `b${i}`, name: "b" }))));
    for (let i = 1; i < l.bands.length; i++) expect(l.bands[i].rect.y).toBeGreaterThanOrEqual(l.bands[i - 1].rect.y + l.bands[i - 1].rect.h);
    for (const n of l.nodes) { const b = l.bands.find((x) => x.id === `b${n.id.slice(1)}`)!; expect(n.rect.y).toBeGreaterThanOrEqual(b.rect.y); expect(n.rect.y + n.rect.h).toBeLessThanOrEqual(b.rect.y + b.rect.h); }
  });
  it("keeps bounds around nodes, bands and routed points", () => {
    const l = computeLayout(model([{ id: "a", title: "a" }, { id: "b", title: "b", band: "z", pos: [1, 2] }], [{ from: "a", to: "b" }])); assertBounds(l);
  });
  it("computes a 300 node, 600 edge layout in under 500ms", () => {
    const nodes = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, title: "n", band: `b${Math.floor(i / 30)}`, pos: [Math.floor((i % 30) / 6), i % 6] as [number, number] }));
    const edges = Array.from({ length: 600 }, (_, i) => ({ from: `n${i % 300}`, to: `n${(i * 37 + 19) % 300}` }));
    const start = performance.now(); const l = computeLayout(model(nodes, edges)); expect(l.nodes).toHaveLength(300); expect(performance.now() - start).toBeLessThan(500);
  });
});
